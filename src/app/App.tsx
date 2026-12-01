import {useLayoutEffect, useMemo, useRef, useState} from 'react';

import {Popover} from '@base-ui/react/popover';
import {useLiveQuery} from '@tanstack/react-db';
import {useHotkeys} from '@tanstack/react-hotkeys';
import {QueryClientProvider, useQuery} from '@tanstack/react-query';
import {
  ChevronLeft,
  ChevronRight,
  Filter as FilterIcon,
  Search,
  Wallet,
} from 'lucide-react';
import {Toaster, toast} from 'sonner';

import {Budget} from '../budget/Budget';
import {
  currentMonth,
  liveSource,
  monthLabel,
  monthRange,
  shiftMonth,
  type Range,
  type Row,
} from '../data/api';
import {demoSource} from '../data/demo';
import {draftChange} from '../data/editChanges';
import {createSession, message, type Session} from '../data/session';
import {useEdits} from '../data/useEdits';
import {useTransactionPages} from '../data/useTransactionPages';
import {RangeEditor} from '../editors/Editors';
import {TransactionEditor, type RowPatch} from '../editors/TransactionEditor';
import {Grid} from '../transactions/Grid';
import {
  cellEditorTriggerId,
  editActions,
  editTitle,
  isCellEditorField,
  reviewShortcut,
  reviewStatusFor,
  reviewTargets,
  transactionCountLabel,
  type CellEditorField,
  type Field,
  type InlineEditorField,
  type ReviewStatus,
} from '../transactions/transactionActions';
import {
  facetLabels,
  filterCommands,
  reviews,
  sortCommands,
  tableCommand,
  transactionCommands,
} from '../transactions/transactionCommands';
import {TransactionTag} from '../transactions/TransactionTag';
import type {Facet, MultiValueFacet} from '../transactions/transactionView';
import {useTransactionGrid} from '../transactions/useTransactionGrid';
import {useTransactionView} from '../transactions/useTransactionView';
import {KeyboardShortcut} from '../ui/KeyboardShortcut';
import {CommandList, Modal, Picker, useInitialFocus} from '../ui/Palette';
import paletteStyles from '../ui/Palette.module.css';
import {shortcuts} from '../ui/shortcuts';
import ui from '../ui/ui.module.css';

import styles from './App.module.css';
import {ShortcutHelp} from './ShortcutHelp';

type Overlay =
  | {
      kind:
        | 'commands'
        | 'sort'
        | 'filters'
        | 'month'
        | 'search'
        | 'range'
        | 'shortcuts'
        | 'connect';
    }
  | {kind: 'facet'; facet: MultiValueFacet}
  | {kind: 'edit'; field: Field; ids: number[]};

type WorkspaceSurface =
  | {
      kind: 'palette';
      overlay: Overlay;
      origin: {element: HTMLElement | null; rowId?: number};
    }
  | {kind: 'inline'; id: number; field: InlineEditorField}
  | {kind: 'cell'; id: number; field: CellEditorField; anchor: HTMLElement};

const tokenStorageKey = 'pounce.lunchMoneyToken';

function readToken() {
  try {
    return localStorage.getItem(tokenStorageKey) ?? undefined;
  } catch {
    return;
  }
}

function createConnection(id: number, token?: string) {
  return {
    session: createSession(token ? liveSource(token) : demoSource()),
    live: Boolean(token),
    id,
  };
}

export function App() {
  const [connection, setConnection] = useState(() => createConnection(0, readToken()));

  function connect(token?: string) {
    try {
      if (token) {
        localStorage.setItem(tokenStorageKey, token);
      } else {
        localStorage.removeItem(tokenStorageKey);
      }
    } catch {
      if (token) {
        toast.warning(
          'The browser could not save the key. This connection lasts until reload.',
        );
      } else {
        toast.warning('The browser could not clear the saved key.');
      }
    }

    setConnection(previous => createConnection(previous.id + 1, token));
  }

  return (
    <QueryClientProvider client={connection.session.query}>
      <Workspace key={connection.id} {...connection} connect={connect} />
      <Toaster theme="system" richColors position="bottom-right" />
    </QueryClientProvider>
  );
}

function useWorkspaceData(session: Session, range: Range) {
  const {
    data: metadata,
    isError: metadataFailed,
    error: metadataError,
    refetch: refetchMetadata,
  } = useQuery({
    queryKey: ['metadata'],
    queryFn: ({signal}) => session.source.metadata(signal),
  });
  const load = useTransactionPages(session, range);
  const {data: allRows = []} = useLiveQuery(session.rows);
  const edits = useEdits(session, allRows);
  const postedRows = useMemo(
    () => edits.rows.filter(row => !row.is_pending),
    [edits.rows],
  );
  const choices = useMemo(
    () => ({
      review: reviews,
      category: metadata?.categories ?? [],
      tag:
        metadata?.tags
          .toSorted((a, b) => a.label.localeCompare(b.label))
          .map(tag => ({...tag, labelContent: <TransactionTag {...tag} />})) ?? [],
      account: metadata?.accounts ?? [],
    }),
    [metadata],
  );
  const lookUp = (facet: Facet, id: string) =>
    choices[facet].find(choice => choice.id === id)?.label ?? id;
  const view = useTransactionView(postedRows, range, metadata);
  // TODO: Index historical payees per budget and persist the index and sync cursor in IndexedDB.
  const payees = useMemo(
    () => [...new Set(postedRows.map(row => row.payee))].sort(),
    [postedRows],
  );
  return {
    metadata,
    metadataFailed,
    metadataError,
    refetchMetadata,
    load,
    edits,
    choices,
    lookUp,
    view,
    payees,
  };
}

function workspaceRowEditors(surface: WorkspaceSurface | undefined, rows: Row[]) {
  if (!surface || surface.kind === 'palette') {
    return {};
  }

  const editorRow = rows.find(row => row.id === surface.id);
  return {
    rowEditor: surface,
    editorRow,
    inlineEditor: editorRow && surface.kind === 'inline' ? surface : undefined,
    cellEditor: editorRow && surface.kind === 'cell' ? surface : undefined,
  };
}

function useWorkspaceSurfaces(data: ReturnType<typeof useWorkspaceData>) {
  const {
    metadata,
    view: {visible, sort},
  } = data;
  const [surface, setSurface] = useState<WorkspaceSurface>();
  const [cellEditorHandle] = useState(() => Popover.createHandle());
  const commandButton = useRef<HTMLButtonElement>(null);
  const pendingFocus = useRef<() => HTMLElement | null>(undefined);
  const palette = surface?.kind === 'palette' ? surface : undefined;
  const overlay = palette?.overlay;
  const {rowEditor, editorRow, inlineEditor, cellEditor} = workspaceRowEditors(
    surface,
    visible,
  );
  const suspended = Boolean(palette) || Boolean(editorRow);
  const grid = useTransactionGrid(visible, suspended, commandButton, metadata);

  useLayoutEffect(() => {
    grid.endRange();
  }, [sort?.column, sort?.direction]);

  useLayoutEffect(() => {
    if (rowEditor && !editorRow) {
      setSurface(current => (current === rowEditor ? undefined : current));
    }
  }, [rowEditor, editorRow]);

  useLayoutEffect(() => {
    if (suspended || !pendingFocus.current) {
      return;
    }
    const restore = pendingFocus.current;
    pendingFocus.current = undefined;
    grid.focusTarget(restore());
  }, [suspended]);
  function restoreFocus() {
    const origin = palette?.origin;
    if (origin?.element?.isConnected) {
      return origin.element;
    }

    return (
      grid.rowElement(origin?.rowId) ??
      grid.rowElement(grid.active) ??
      commandButton.current
    );
  }

  function open(next: Overlay) {
    const origin = palette?.origin ?? {
      element:
        document.activeElement instanceof HTMLElement ? document.activeElement : null,
      rowId: grid.focusedTransaction()?.id,
    };
    setSurface({kind: 'palette', overlay: next, origin});
  }

  function close() {
    pendingFocus.current = restoreFocus;
    setSurface(current => (current === palette ? undefined : current));
  }

  return {
    palette,
    overlay,
    editorRow,
    inlineEditor,
    cellEditor,
    suspended,
    grid,
    cellEditorHandle,
    commandButton,
    pendingFocus,
    setSurface,
    restoreFocus,
    open,
    close,
  };
}

function workspaceEditors(
  data: ReturnType<typeof useWorkspaceData>,
  surfaces: ReturnType<typeof useWorkspaceSurfaces>,
) {
  const {edits, view} = data;
  const {
    overlay,
    palette,
    grid,
    cellEditor,
    inlineEditor,
    editorRow,
    commandButton,
    pendingFocus,
    setSurface,
    open,
    close,
  } = surfaces;
  function clearFilters() {
    view.clearFilters();
    if (overlay) {
      close();
    }
  }

  function changeRows(label: string, rows: Row[], patch: RowPatch) {
    if (overlay) {
      close();
    }
    edits.save({
      label,
      changes: rows.flatMap(row => {
        const change = draftChange(row, typeof patch === 'function' ? patch(row) : patch);
        return change ? [change] : [];
      }),
    });
  }

  function showEditor(field: Field, rows: Row[]) {
    if (!rows.length) {
      return;
    }

    if (rows.length === 1 && !palette) {
      const [{id}] = rows;
      const anchor = grid.cellElement(id, field);
      if (anchor) {
        anchor.scrollIntoView({block: 'nearest', inline: 'nearest'});
        setSurface(
          isCellEditorField(field)
            ? {kind: 'cell', id, field, anchor}
            : {kind: 'inline', id, field},
        );
        return;
      }
    }

    open({kind: 'edit', field, ids: rows.map(row => row.id)});
  }

  function closeCellEditor(restoreRowFocus: boolean) {
    if (!cellEditor) {
      return;
    }

    setSurface(current => (current === cellEditor ? undefined : current));
    if (restoreRowFocus) {
      pendingFocus.current = () =>
        grid.rowElement(cellEditor.id) ?? commandButton.current;
    }
  }

  function review(status: ReviewStatus, rows: Row[]) {
    const candidates = reviewTargets(rows, status);
    if (!candidates.length) {
      return;
    }

    changeRows(
      status === 'reviewed' ? 'Marked reviewed' : 'Marked unreviewed',
      candidates,
      {status},
    );
  }

  function finishInline(value?: string, restore = true) {
    if (!inlineEditor) {
      return;
    }
    const {id, field} = inlineEditor;
    setSurface(current => (current === inlineEditor ? undefined : current));
    const row = editorRow;
    if (value !== undefined && row) {
      if (field === 'payee') {
        changeRows('Changed payee', [row], {payee: value});
      } else {
        changeRows('Changed note', [row], {notes: value});
      }
    }
    if (restore) {
      pendingFocus.current = () => grid.rowElement(id) ?? commandButton.current;
    }
  }

  return {clearFilters, changeRows, showEditor, closeCellEditor, review, finishInline};
}

function useWorkspaceShortcuts({
  data,
  surfaces,
  editors,
  month,
  go,
  toggleBudget,
}: {
  data: ReturnType<typeof useWorkspaceData>;
  surfaces: ReturnType<typeof useWorkspaceSurfaces>;
  editors: ReturnType<typeof workspaceEditors>;
  month: string;
  go: (month: string) => void;
  toggleBudget: () => void;
}) {
  const {
    edits,
    load,
    view: {visible},
  } = data;
  const {grid, suspended, open} = surfaces;
  const {keyboardTargets} = grid;
  const {clearFilters, review, showEditor} = editors;
  const gridKeys = !suspended && grid.hasFocus;
  const canNavigateRows = !suspended && visible.length > 0;
  const enterGridKeys = canNavigateRows && !grid.hasFocus;
  const readyForEdit = !load.isPending;
  useHotkeys([
    {
      hotkey: shortcuts.commands,
      callback: () => open({kind: 'commands'}),
      options: {enabled: !suspended},
    },
    {
      hotkey: shortcuts.undo,
      callback: () => edits.replay('undo'),
      options: {enabled: edits.canUndo && !suspended},
    },
    {
      hotkey: shortcuts.redo,
      callback: () => edits.replay('redo'),
      options: {enabled: edits.canRedo && !suspended},
    },
    {
      hotkey: shortcuts.sort,
      callback: () => open({kind: 'sort'}),
      options: {enabled: !suspended},
    },
    {
      hotkey: shortcuts.filter,
      callback: () => open({kind: 'filters'}),
      options: {enabled: !suspended},
    },
    {hotkey: shortcuts.budget, callback: toggleBudget, options: {enabled: !suspended}},
    {
      hotkey: shortcuts.clearFilters,
      callback: clearFilters,
      options: {enabled: !suspended},
    },
    {
      hotkey: shortcuts.dismiss,
      callback: event => {
        if (grid.escape()) {
          event.preventDefault();
        }
      },
      options: {enabled: !suspended, preventDefault: false, stopPropagation: false},
    },
    {
      hotkey: shortcuts.help,
      callback: () => open({kind: 'shortcuts'}),
      options: {enabled: !suspended},
    },
    {
      hotkey: shortcuts.nextMonth,
      callback: () => go(shiftMonth(month, 1)),
      options: {enabled: !suspended},
    },
    {
      hotkey: shortcuts.previousMonth,
      callback: () => go(shiftMonth(month, -1)),
      options: {enabled: !suspended},
    },
    {
      hotkey: shortcuts.currentMonth,
      callback: () => go(currentMonth()),
      options: {enabled: !suspended},
    },
    {
      hotkey: shortcuts.pickMonth,
      callback: () => open({kind: 'month'}),
      options: {enabled: !suspended},
    },
    {
      hotkey: shortcuts.firstRow,
      callback: () => grid.jumpToEdge('first'),
      options: {enabled: canNavigateRows},
    },
    {
      hotkey: shortcuts.lastRow,
      callback: () => grid.jumpToEdge('last'),
      options: {enabled: canNavigateRows},
    },
    {
      hotkey: 'ArrowDown',
      callback: () => grid.move(1),
      options: {enabled: enterGridKeys},
    },
    {hotkey: 'ArrowUp', callback: () => grid.move(-1), options: {enabled: enterGridKeys}},
    {
      hotkey: shortcuts.halfPageDown,
      callback: () => grid.move(1, false, 0.5),
      options: {enabled: canNavigateRows, ignoreInputs: true},
    },
    {
      hotkey: shortcuts.halfPageUp,
      callback: () => grid.move(-1, false, 0.5),
      options: {enabled: canNavigateRows, ignoreInputs: true},
    },
    {
      hotkey: shortcuts.nextRow,
      callback: () => grid.move(1),
      options: {enabled: canNavigateRows},
    },
    {
      hotkey: shortcuts.previousRow,
      callback: () => grid.move(-1),
      options: {enabled: canNavigateRows},
    },
    {
      hotkey: shortcuts.extendSelectionDown,
      callback: () => grid.move(1, true),
      options: {enabled: gridKeys},
    },
    {
      hotkey: shortcuts.extendSelectionUp,
      callback: () => grid.move(-1, true),
      options: {enabled: gridKeys},
    },
    {
      hotkey: shortcuts.toggleSelection,
      callback: grid.toggleFocused,
      options: {enabled: gridKeys},
    },
    {
      hotkey: shortcuts.selectRange,
      callback: grid.extendToFocused,
      options: {enabled: gridKeys},
    },
    {
      hotkey: reviewShortcut,
      callback: () => {
        const rows = keyboardTargets();
        review(reviewStatusFor(rows), rows);
      },
      options: {enabled: !suspended && readyForEdit},
    },
    ...Object.values(editActions).map(({field, key}) => ({
      hotkey: key,
      callback: () => showEditor(field, keyboardTargets()),
      options: {enabled: !suspended && readyForEdit},
    })),
  ]);
}

function workspaceModal({
  session,
  data,
  surfaces,
  editors,
  month,
  go,
  range,
  widen,
  live,
  connect,
}: {
  session: Session;
  data: ReturnType<typeof useWorkspaceData>;
  surfaces: ReturnType<typeof useWorkspaceSurfaces>;
  editors: ReturnType<typeof workspaceEditors>;
  month: string;
  go: (month: string) => void;
  range: Range;
  widen: (range: Range) => void;
  live: boolean;
  connect: (token?: string) => void;
}) {
  const {metadata, choices, load, edits, view, payees} = data;
  const {filters, search, gridSort, visible} = view;
  const {palette, overlay, grid, open, close} = surfaces;
  const {focusedRow, selectedRows} = grid;
  const {clearFilters, changeRows, showEditor, review} = editors;
  if (!overlay) {
    return;
  }
  const overlayTargets =
    overlay.kind === 'edit'
      ? overlay.ids.flatMap(id => {
          const row = session.rows.get(id);
          return row ? [row] : [];
        })
      : [];

  const clearFiltersCommand = tableCommand('clear', clearFilters);
  const globalCommands = [
    tableCommand('filter', () => open({kind: 'filters'}), {
      items: buildFilterCommands,
      search: 'inline',
    }),
    clearFiltersCommand,
    tableCommand('sort', () => open({kind: 'sort'}), {
      items: buildSortCommands,
      search: 'inline',
    }),
    tableCommand('search', () => open({kind: 'search'})),
    tableCommand('previous', () => go(shiftMonth(month, -1))),
    tableCommand('next', () => go(shiftMonth(month, 1))),
    tableCommand('month', () => open({kind: 'month'})),
    tableCommand('current', () => go(currentMonth())),
    ...(edits.canUndo
      ? [
          tableCommand('undo', () => {
            close();
            edits.replay('undo');
          }),
        ]
      : []),
    ...(edits.canRedo
      ? [
          tableCommand('redo', () => {
            close();
            edits.replay('redo');
          }),
        ]
      : []),
  ];

  function commandTargets() {
    if (selectedRows.length) {
      return selectedRows;
    }
    return palette
      ? visible.filter(row => row.id === palette.origin.rowId)
      : focusedRow
        ? [focusedRow]
        : [];
  }

  const actionRows = commandTargets();
  const commandItems = !load.isPending
    ? transactionCommands(
        actionRows,
        field => showEditor(field, actionRows),
        status => review(status, actionRows),
      )
    : [];

  function chooseFacet(facet: MultiValueFacet, id: string) {
    view.chooseFacet(facet, id);
    close();
  }

  function buildFilterCommands() {
    return filterCommands(
      choices,
      filters,
      {
        openFacet: facet => open({kind: 'facet', facet}),
        chooseFacet,
        toggleFacet: view.toggleFacet,
        chooseReview: status => {
          view.setReview(status);
          close();
        },
      },
      clearFiltersCommand,
    );
  }

  function buildSortCommands() {
    return sortCommands(gridSort, Boolean(search), sort => {
      view.setSort(sort);
      close();
    });
  }

  function renderOverlay(current: Overlay) {
    switch (current.kind) {
      case 'commands':
        return {
          title: 'Commands',
          body: <CommandList items={[...commandItems, ...globalCommands]} />,
        };
      case 'sort':
        return {
          title: 'Sort by',
          back: () => open({kind: 'commands'}),
          body: <CommandList items={buildSortCommands()} />,
        };
      case 'filters':
        return {
          title: 'Filter',
          back: () => open({kind: 'commands'}),
          body: <CommandList items={buildFilterCommands()} />,
        };
      case 'facet': {
        const {facet} = current;
        const checked = filters[facet];
        const items = choices[facet].map(choice => ({
          ...choice,
          mark: checked.includes(choice.id)
            ? ('checked' as const)
            : ('unchecked' as const),
        }));

        return {
          title: `Filter by ${facetLabels[facet].toLowerCase()}`,
          back: () => open({kind: 'filters'}),
          body: (
            <Picker
              title={`Search ${facetLabels[facet].toLowerCase()}`}
              items={items}
              choose={id => chooseFacet(facet, id)}
              modifierToggle={id => view.toggleFacet(facet, id)}
              footer={
                <>
                  <small>
                    <KeyboardShortcut binding={shortcuts.toggleFilterValue} /> toggles
                    values
                  </small>
                  <button type="button" onClick={close}>
                    Done
                  </button>
                </>
              }
            />
          ),
        };
      }
      case 'month':
        return {
          title: 'Go to month',
          body: (
            <Picker
              title="Search months"
              items={Array.from({length: 180}, (_, index) => {
                const id = shiftMonth(currentMonth(), 12 - index);
                return {id, label: monthLabel(id), aliases: [id]};
              })}
              choose={go}
            />
          ),
        };
      case 'search':
        return {
          title: 'Search',
          body: (
            <SearchEditor
              value={search}
              count={visible.length}
              range={range}
              pending={load.isPending}
              update={view.setSearch}
              done={close}
              wider={() => open({kind: 'range'})}
            />
          ),
        };
      case 'range':
        return {
          title: 'Search a wider date range',
          back: () => open({kind: 'search'}),
          body: (
            <RangeEditor
              range={range}
              apply={next => {
                widen(next);
                grid.reset();
                open({kind: 'search'});
              }}
            />
          ),
        };
      case 'connect':
        return {
          title: 'Connect Lunch Money',
          body: <Connect connect={connect} live={live} />,
        };
      case 'shortcuts':
        return {
          title: 'Keyboard shortcuts',
          body: <ShortcutHelp />,
        };
      case 'edit': {
        const {field} = current;
        return {
          title: overlayTargets.length
            ? `${editTitle(field, overlayTargets.length > 1)} · ${transactionCountLabel(overlayTargets.length)}`
            : 'Transaction unavailable',
          body: (
            <TransactionEditor
              field={field}
              rows={overlayTargets}
              metadata={metadata}
              payees={payees}
              save={(label, patch) => changeRows(label, overlayTargets, patch)}
              close={close}
            />
          ),
        };
      }
    }
  }
  return renderOverlay(overlay);
}

function WorkspaceStatus({data}: {data: ReturnType<typeof useWorkspaceData>}) {
  const {edits, load, view} = data;

  return (
    <>
      <footer className={`${ui.controls} ${styles.status}`}>
        <span role="status">
          {edits.busy
            ? 'Saving…'
            : load.isPending
              ? 'Loading transactions…'
              : transactionCountLabel(view.visible.length)}
        </span>
        {edits.canUndo && (
          <button type="button" onClick={() => edits.replay('undo')}>
            Undo
          </button>
        )}
        {edits.canRedo && (
          <button type="button" onClick={() => edits.replay('redo')}>
            Redo
          </button>
        )}
      </footer>
      {edits.issues.length > 0 && (
        <div className={styles.warning} role="alert">
          <button type="button" onClick={edits.clearIssues}>
            Dismiss
          </button>
          {edits.issues.map(issue => (
            <p key={issue}>{issue}</p>
          ))}
        </div>
      )}
    </>
  );
}

function WorkspaceOverlays({
  data,
  surfaces,
  editors,
  modal,
}: {
  data: ReturnType<typeof useWorkspaceData>;
  surfaces: ReturnType<typeof useWorkspaceSurfaces>;
  editors: ReturnType<typeof workspaceEditors>;
  modal: ReturnType<typeof workspaceModal>;
}) {
  const {
    metadata,
    payees,
    view: {visible},
  } = data;
  const {overlay, cellEditor, editorRow, cellEditorHandle, close, restoreFocus} =
    surfaces;
  const {changeRows, closeCellEditor, showEditor} = editors;

  return (
    <>
      <Popover.Root
        handle={cellEditorHandle}
        open={Boolean(cellEditor)}
        triggerId={
          cellEditor ? cellEditorTriggerId(cellEditor.field, cellEditor.id) : null
        }
        onOpenChange={(open, {trigger, reason}) => {
          if (!open) {
            closeCellEditor(reason === 'escape-key');
            return;
          }

          const cell = trigger?.closest<HTMLElement>('[data-editor-cell]');
          const field = cell?.dataset.editorCell;
          const id = cell?.closest<HTMLElement>('[data-row-id]')?.dataset.rowId;
          const row = visible.find(row => row.id === Number(id));
          if (row && isCellEditorField(field)) {
            showEditor(field, [row]);
          }
        }}
      >
        {cellEditor && editorRow && (
          <Popover.Portal>
            <Popover.Positioner
              anchor={cellEditor.anchor}
              align="start"
              sideOffset={4}
              className={paletteStyles.cellEditorPositioner}
            >
              <Popover.Popup
                className={paletteStyles.cellEditorPopup}
                aria-label={editTitle(cellEditor.field, false)}
                initialFocus={false}
                finalFocus={false}
              >
                <TransactionEditor
                  key={cellEditor.field + cellEditor.id}
                  field={cellEditor.field}
                  rows={[editorRow]}
                  metadata={metadata}
                  payees={payees}
                  close={() => closeCellEditor(true)}
                  save={(label, patch) => {
                    closeCellEditor(true);
                    changeRows(label, [editorRow], patch);
                  }}
                />
              </Popover.Popup>
            </Popover.Positioner>
          </Popover.Portal>
        )}
      </Popover.Root>
      {modal && overlay && (
        <Modal title={modal.title} close={close} restore={restoreFocus} back={modal.back}>
          <div
            key={
              overlay.kind === 'facet'
                ? `facet:${overlay.facet}`
                : overlay.kind === 'edit'
                  ? `edit:${overlay.field}`
                  : overlay.kind
            }
          >
            {modal.body}
          </div>
        </Modal>
      )}
    </>
  );
}

function Workspace({
  session,
  live,
  connect,
}: {
  session: Session;
  live: boolean;
  connect: (token?: string) => void;
}) {
  const [month, setMonth] = useState(currentMonth);
  const [customRange, setCustomRange] = useState<Range>();

  const [budgetOpen, setBudgetOpen] = useState(true);
  const budgetButton = useRef<HTMLButtonElement>(null);
  const range = customRange ?? monthRange(month);
  const data = useWorkspaceData(session, range);
  const surfaces = useWorkspaceSurfaces(data);
  const editors = workspaceEditors(data, surfaces);
  const {metadata, metadataFailed, metadataError, refetchMetadata, load, view, lookUp} =
    data;
  const {gridSort, search, visible} = view;
  const {
    palette,
    grid,
    suspended,
    inlineEditor,
    cellEditorHandle,
    commandButton,
    setSurface,
    open,
    close,
  } = surfaces;
  const {showEditor, finishInline} = editors;
  const {selectedRows} = grid;

  function go(next: string) {
    setMonth(next);
    setCustomRange(undefined);
    grid.reset();
    if (palette) {
      close();
    } else {
      setSurface(undefined);
    }
  }

  function toggleBudget() {
    if (budgetOpen && document.activeElement?.closest('#monthly-budget')) {
      budgetButton.current?.focus({preventScroll: true});
    }
    setBudgetOpen(open => !open);
  }

  useWorkspaceShortcuts({data, surfaces, editors, month, go, toggleBudget});
  const modal = workspaceModal({
    session,
    data,
    surfaces,
    editors,
    month,
    go,
    range,
    widen: setCustomRange,
    live,
    connect,
  });
  return (
    <>
      <header className={styles.top}>
        <strong>Pounce</strong>
        <span>{live ? 'Lunch Money' : 'Sample data'}</span>
        <button type="button" onClick={() => open({kind: 'connect'})}>
          {live ? 'Connection' : 'Connect Lunch Money'}
        </button>
        <button type="button" onClick={() => open({kind: 'shortcuts'})}>
          Shortcuts <KeyboardShortcut binding={shortcuts.help} />
        </button>
        <button
          type="button"
          ref={commandButton}
          onClick={() => open({kind: 'commands'})}
        >
          Commands <KeyboardShortcut binding={shortcuts.commands} />
        </button>
      </header>
      <main className={styles.layout}>
        <section className={styles.workspace} aria-labelledby="title">
          <h1 id="title">Transactions</h1>
          <div className={`${ui.controls} ${styles.transactionToolbar}`}>
            <button
              type="button"
              onClick={() => go(shiftMonth(month, -1))}
              aria-label="Previous month"
              aria-keyshortcuts={!suspended ? shortcuts.previousMonth : undefined}
            >
              <ChevronLeft className={ui.actionIcon} aria-hidden />
            </button>
            <button type="button" onClick={() => open({kind: 'month'})}>
              {monthLabel(month)}
            </button>
            <button
              type="button"
              onClick={() => go(shiftMonth(month, 1))}
              aria-label="Next month"
              aria-keyshortcuts={!suspended ? shortcuts.nextMonth : undefined}
            >
              <ChevronRight className={ui.actionIcon} aria-hidden />
            </button>
            <button type="button" onClick={() => open({kind: 'filters'})}>
              <FilterIcon className={ui.actionIcon} aria-hidden />
              Filter
            </button>
            <button type="button" onClick={() => open({kind: 'search'})}>
              <Search className={ui.actionIcon} aria-hidden />
              Search
            </button>
            <button
              ref={budgetButton}
              type="button"
              aria-expanded={budgetOpen}
              aria-controls="monthly-budget"
              aria-keyshortcuts={shortcuts.budget}
              onClick={toggleBudget}
            >
              <Wallet className={ui.actionIcon} aria-hidden />
              Budget
            </button>
            {selectedRows.length > 0 && (
              <div className={styles.selectionToolbar}>
                <span role="status">
                  {transactionCountLabel(selectedRows.length)} selected
                </span>
                <button type="button" onClick={() => open({kind: 'commands'})}>
                  Selection actions
                </button>
                <button type="button" onClick={grid.clearSelection}>
                  Clear selection
                </button>
              </div>
            )}
          </div>
          <div className={`${ui.controls} ${styles.chips}`} aria-label="Active filters">
            {view.activeFilters.map(({facet, id}) => (
              <button
                type="button"
                key={facet + id}
                onClick={() => view.toggleFacet(facet, id)}
                aria-label={`Remove filter ${lookUp(facet, id)}`}
              >
                {lookUp(facet, id)} ×
              </button>
            ))}
            {search && (
              <button
                type="button"
                onClick={() => view.setSearch('')}
                aria-label="Clear search"
              >
                Search: {search} ×
              </button>
            )}
            {customRange && (
              <button
                type="button"
                onClick={() => go(month)}
                aria-label="Return to month"
              >
                {range.start} – {range.end} ×
              </button>
            )}
          </div>
          {metadataFailed && (
            <p role="alert">
              {message(metadataError)}{' '}
              <button type="button" onClick={() => void refetchMetadata()}>
                Retry metadata
              </button>
            </p>
          )}
          {load.isError && (
            <p role="alert">
              {message(load.error)}{' '}
              <button type="button" onClick={() => void load.retry()}>
                Retry transactions
              </button>
            </p>
          )}
          <Grid
            rows={visible}
            sort={gridSort}
            onSort={view.setSort}
            interaction={grid}
            open={(field, row) => showEditor(field, [row])}
            cellEditorHandle={cellEditorHandle}
            inlineEditor={
              inlineEditor && {
                ...inlineEditor,
                payees: data.payees,
                apply: finishInline,
                cancel: () => finishInline(),
                leave: value => finishInline(value, false),
              }
            }
            metadata={metadata}
            loading={load.isPending}
          />
          <WorkspaceStatus data={data} />
        </section>
        <Budget
          session={session}
          month={month}
          metadata={metadata}
          hidden={!budgetOpen}
        />
      </main>
      <WorkspaceOverlays
        data={data}
        surfaces={surfaces}
        editors={editors}
        modal={modal}
      />
    </>
  );
}

function SearchEditor({
  value,
  update,
  done,
  wider,
  range,
  count,
  pending,
}: {
  value: string;
  update: (value: string) => void;
  done: () => void;
  wider: () => void;
  range: Range;
  count: number;
  pending: boolean;
}) {
  const input = useInitialFocus<HTMLInputElement>();
  return (
    <form
      className={ui.editor}
      onSubmit={event => {
        event.preventDefault();
        done();
      }}
    >
      <label>
        Payee, bank descriptor, or notes
        <input ref={input} value={value} onChange={event => update(event.target.value)} />
      </label>
      <p role="status">
        {range.start} – {range.end} ·{' '}
        {pending ? 'Loading…' : transactionCountLabel(count)}
      </p>
      <div className={ui.controls}>
        <button type="submit">Show results</button>
        <button type="button" onClick={wider}>
          Search a wider date range
        </button>
      </div>
    </form>
  );
}

function Connect({connect, live}: {connect: (token?: string) => void; live: boolean}) {
  const [token, setToken] = useState('');
  return (
    <form
      className={ui.editor}
      onSubmit={event => {
        event.preventDefault();
        if (token.trim()) {
          connect(token.trim());
        }
      }}
    >
      <label>
        Lunch Money API token
        <input
          type="password"
          autoComplete="off"
          value={token}
          onChange={event => setToken(event.target.value)}
        />
      </label>
      <p>
        This browser saves your token for this site and sends it directly to Lunch Money.
        Disconnect clears the saved token.
      </p>
      <div className={ui.controls}>
        <button type="submit" disabled={!token.trim()}>
          Connect
        </button>
        {live && (
          <button type="button" onClick={() => connect()}>
            Disconnect
          </button>
        )}
      </div>
    </form>
  );
}
