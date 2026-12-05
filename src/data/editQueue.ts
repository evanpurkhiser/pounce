import type {EditOp, WriteIssue} from './editChanges';

interface Entry<Edit> {
  operation?: never;
  id: symbol;
  edit: Edit;
}

interface Save<Edit> {
  operation: 'save';
  entry: Entry<Edit>;
}

type Job<Edit> = Save<Edit> | {operation: 'undo' | 'redo'; entry: Entry<Edit>};
type Redo<Edit> = Entry<Edit> | Save<Edit>;

interface History<Edit> {
  undo: Array<Entry<Edit>>;
  redo: Array<Redo<Edit>>;
}

type Phase<Edit> =
  | {kind: 'idle'}
  | {kind: 'writing'; job: Job<Edit>}
  | {kind: 'recovering'};

export interface EditResult<Edit> {
  applied?: Edit;
  remaining?: Edit;
  savedCount?: number;
  interruptedLabel?: string;
  issues: WriteIssue[];
}

interface Completion<Edit> {
  operation: EditOp;
  label: string;
  result: EditResult<Edit>;
}

export type EditIssue =
  | WriteIssue
  | {kind: 'discarded'; count: number}
  | {kind: 'refreshFailed'; issues: WriteIssue[]};

interface State<Edit> {
  phase: Phase<Edit>;
  queued: Array<Job<Edit>>;
  history: History<Edit>;
  issues: EditIssue[];
  completion?: Completion<Edit>;
}

type Event<Edit> =
  | {type: 'save'; entry: Entry<Edit>}
  | {type: 'replay'; direction: 'undo' | 'redo'; item: Redo<Edit>}
  | {type: 'started'; job: Job<Edit>}
  | {type: 'settled'; job: Job<Edit>; result: EditResult<Edit>; splitId: symbol}
  | {type: 'recovered'; issues: WriteIssue[]}
  | {type: 'clearIssues'};

interface Adapter<Edit> {
  persist(edit: Edit, operation: EditOp): Promise<EditResult<Edit>>;
  recover(edit: Edit): Promise<WriteIssue[]>;
}

const idle = {kind: 'idle'} as const;

function pendingJobs<Edit>(phase: Phase<Edit>, queued: Array<Job<Edit>>) {
  return phase.kind === 'writing' ? [phase.job, ...queued] : queued;
}

export function pendingEdits<Edit>({phase, queued}: State<Edit>) {
  return pendingJobs(phase, queued).map(({operation, entry: {id, edit}}) => ({
    operation,
    id,
    edit,
  }));
}

function isDraft<Edit>(item: Redo<Edit>): item is Save<Edit> {
  return item.operation === 'save';
}

function moveEntry<Edit>(
  {undo, redo}: History<Edit>,
  {operation, entry}: Job<Edit>,
  moved = entry,
  remaining?: Entry<Edit>,
): History<Edit> {
  if (operation === 'undo') {
    return {
      undo: undo.flatMap(item =>
        item.id !== entry.id ? [item] : remaining ? [remaining] : [],
      ),
      redo: [...redo, moved],
    };
  }
  return {
    undo: [...undo, moved],
    redo: redo.flatMap(item =>
      isDraft(item) || item.id !== entry.id ? [item] : remaining ? [remaining] : [],
    ),
  };
}

function recordSave<Edit>(
  {undo, redo}: History<Edit>,
  entry: Entry<Edit>,
): History<Edit> {
  return {undo: [...undo, entry], redo: redo.filter(isDraft)};
}

// Reduce the same intents for the optimistic UI and for the history confirmed
// by receipts. Canceling a pending intent removes its projected effects.
export function projectedHistory<Edit>({phase, queued, history}: State<Edit>) {
  return pendingJobs(phase, queued).reduce(
    (current, job) =>
      job.operation === 'save' ? recordSave(current, job.entry) : moveEntry(current, job),
    history,
  );
}

function queueReplay<Edit>(
  state: State<Edit>,
  direction: 'undo' | 'redo',
  item: Redo<Edit>,
): State<Edit> {
  const {history, queued} = state;
  const tail = queued.at(-1);
  if (direction === 'undo' && tail?.operation === 'save') {
    return {
      ...state,
      history: {...history, redo: [...history.redo, tail]},
      queued: queued.slice(0, -1),
    };
  }

  if (isDraft(item)) {
    return {
      ...state,
      history: {...history, redo: history.redo.filter(draft => draft !== item)},
      queued: [...queued, item],
    };
  }
  if (
    tail &&
    tail.operation !== 'save' &&
    tail.operation !== direction &&
    tail.entry.id === item.id
  ) {
    return {...state, queued: queued.slice(0, -1)};
  }
  return {...state, queued: [...queued, {operation: direction, entry: item}]};
}

function applyResult<Edit>(
  {history, queued}: State<Edit>,
  {job, result: {applied, remaining}, splitId}: Extract<Event<Edit>, {type: 'settled'}>,
) {
  const {entry} = job;
  if (!applied) {
    return {
      history,
      queued:
        job.operation === 'save'
          ? queued.filter(item => item.entry.id !== entry.id)
          : queued,
    };
  }

  const confirmed = {
    ...entry,
    id: job.operation !== 'save' && remaining ? splitId : entry.id,
    edit: applied,
  };
  const updatedQueue = queued.map(item =>
    item.entry.id === entry.id ? {...item, entry: confirmed} : item,
  );
  if (job.operation === 'save') {
    return {history: recordSave(history, confirmed), queued: updatedQueue};
  }

  const unfinished = remaining && {...entry, edit: remaining};
  return {
    history: moveEntry(history, job, confirmed, unfinished),
    queued: updatedQueue,
  };
}

function transition<Edit extends {label: string}>(
  state: State<Edit>,
  event: Event<Edit>,
): State<Edit> {
  switch (event.type) {
    case 'save':
      return {
        ...state,
        queued: [...state.queued, {operation: 'save', entry: event.entry}],
        history: {...state.history, redo: []},
      };
    case 'replay':
      return queueReplay(state, event.direction, event.item);
    case 'started':
      return {
        ...state,
        phase: {kind: 'writing', job: event.job},
        queued: state.queued.slice(1),
        issues: [],
      };
    case 'settled': {
      const {job, result} = event;
      const next = applyResult(state, event);
      const completion = {operation: job.operation, label: job.entry.edit.label, result};
      if (!result.issues.length) {
        return {...state, ...next, phase: idle, completion};
      }

      const discarded = state.queued.length;
      const issues: EditIssue[] = [...result.issues];
      if (discarded) {
        issues.push({kind: 'discarded', count: discarded});
      }
      return {
        ...state,
        phase: {kind: 'recovering'},
        queued: [],
        history: {
          ...next.history,
          redo: next.history.redo.filter(item => !isDraft(item)),
        },
        issues,
        completion,
      };
    }
    case 'recovered':
      return {
        ...state,
        phase: idle,
        issues: event.issues.length
          ? [...state.issues, {kind: 'refreshFailed', issues: event.issues}]
          : state.issues,
      };
    case 'clearIssues':
      return {...state, issues: []};
  }
}

export function createEditQueue<Edit extends {label: string}>(adapter: Adapter<Edit>) {
  let state: State<Edit> = {
    phase: idle,
    queued: [],
    history: {undo: [], redo: []},
    issues: [],
  };
  const listeners = new Set<() => void>();

  function dispatch(event: Event<Edit>) {
    const next = transition(state, event);
    if (next !== state) {
      state = next;
      for (const notify of listeners) {
        notify();
      }
    }
  }

  async function drain() {
    while (state.phase.kind === 'idle' && state.queued.length) {
      const [job] = state.queued;
      const {edit} = job.entry;
      dispatch({type: 'started', job});

      const result = await adapter
        .persist(edit, job.operation)
        .catch((error: unknown): EditResult<Edit> => ({
          issues: [{kind: 'unexpectedFailure', error}],
        }));
      dispatch({type: 'settled', job, result, splitId: Symbol()});
      if (result.issues.length) {
        const issues = await adapter
          .recover(edit)
          .catch((error: unknown): WriteIssue[] => [{kind: 'unexpectedFailure', error}]);
        dispatch({type: 'recovered', issues});
      }
    }
  }

  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    save(edit: Edit) {
      dispatch({type: 'save', entry: {id: Symbol(), edit}});
      void drain();
    },
    replay(direction: 'undo' | 'redo') {
      const item = projectedHistory(state)[direction].at(-1);
      if (!item) {
        return;
      }

      dispatch({type: 'replay', direction, item});
      void drain();
      const entry = isDraft(item) ? item.entry : item;
      return entry.edit;
    },
    clearIssues: () => dispatch({type: 'clearIssues'}),
  };
}
