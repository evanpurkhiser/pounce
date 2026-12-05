import {
  isSplitOrGrouped,
  listTransactions,
  monthRange,
  type DataSource,
  type Row,
  type Update,
} from './api';
import {
  editUpdate,
  equalField,
  patchKeys,
  pickFields,
  resolvePatch,
  tagChanges,
  type Edit,
  type EditKind,
  type EditUpdate,
  type WriteIssue,
  type WriteReceipt,
} from './editChanges';

type PreparedUpdate = Update & {original: Row; addTags?: number[]};

async function readMissingRows(source: DataSource, ids: number[]) {
  const found: Row[] = [];
  const issues: WriteIssue[] = [];
  for (let index = 0; index < ids.length; index += 16) {
    const batch = ids.slice(index, index + 16);
    const fetched = await Promise.allSettled(batch.map(id => source.get(id)));
    for (const [offset, result] of fetched.entries()) {
      const id = batch[offset];
      if (result.status === 'rejected') {
        issues.push({
          kind: 'requestFailed',
          operation: 'read',
          ids: [id],
          error: result.reason,
        });
      } else if (result.value.id !== id) {
        issues.push({kind: 'unavailable', id});
      } else {
        found.push(result.value);
      }
    }
  }
  return {found, issues};
}

function compareWrite(update: EditUpdate, original: Row, kind: EditKind) {
  const desired = resolvePatch(update, original);
  const fields = patchKeys(desired);
  const changed = fields.filter(key => !equalField(key, original, desired));
  const satisfied = fields.filter(key => !changed.includes(key));
  const conflicts =
    kind === 'save'
      ? []
      : changed.filter(
          key => key !== 'tag_ids' && !equalField(key, original, update.expected),
        );

  return {
    patch: changed.length ? pickFields(desired, changed) : undefined,
    satisfied,
    conflicts,
  };
}

function recordWrite(
  {id, original, patch, addTags}: PreparedUpdate,
  row: Row,
  receipt: WriteReceipt,
) {
  const requested = patchKeys(patch);
  const saved = requested.filter(key =>
    key === 'tag_ids' && addTags
      ? addTags.every(tag => row.tag_ids.includes(tag))
      : equalField(key, row, patch),
  );
  if (saved.length !== requested.length) {
    receipt.issues.push({
      kind: 'differentValue',
      id,
      fields: requested.filter(key => !saved.includes(key)),
    });
  }
  if (!saved.length) {
    return;
  }

  const before = pickFields(original, saved);
  if (addTags && saved.includes('tag_ids')) {
    before.tag_ids = row.tag_ids.filter(tag => !addTags.includes(tag));
  }
  receipt.written.push({id, before, after: pickFields(row, saved)});
}

interface ConfirmedRows {
  get(id: number): Row | undefined;
  merge(row: Row): void;
}

export function createTransactionWriter(source: DataSource, rows: ConfirmedRows) {
  async function readMonthSnapshots(months: ReadonlySet<string>) {
    const snapshots: Row[][] = [];
    for (const month of months) {
      snapshots.push(await listTransactions(source, monthRange(month)));
    }
    return snapshots.flat();
  }

  async function reconcile(ids: number[]): Promise<WriteIssue[]> {
    let snapshots: Row[] = [];
    if (ids.length > 16) {
      const months = new Set(
        ids.flatMap(id => {
          const date = rows.get(id)?.date;
          return date ? [date.slice(0, 7)] : [];
        }),
      );
      try {
        snapshots = await readMonthSnapshots(months);
      } catch (error) {
        return [{kind: 'requestFailed', operation: 'read', ids, error}];
      }
    }

    const current = new Map(snapshots.map(row => [row.id, row]));
    const {found, issues} = await readMissingRows(
      source,
      ids.filter(id => !current.has(id)),
    );
    for (const row of found) {
      current.set(row.id, row);
    }

    for (const id of ids) {
      const row = current.get(id);
      if (row) {
        mergeConfirmed(row, issues);
      }
    }
    return issues;
  }

  function mergeConfirmed(row: Row, issues: WriteIssue[]) {
    try {
      rows.merge(row);
    } catch (error) {
      issues.push({kind: 'cacheUpdateFailed', id: row.id, error});
    }
  }

  function recordConfirmedWrites(
    batch: PreparedUpdate[],
    confirmed: Row[],
    receipt: WriteReceipt,
  ) {
    const byId = new Map(confirmed.map(row => [row.id, row]));
    for (const update of batch) {
      const row = byId.get(update.id);
      if (!row) {
        receipt.issues.push({kind: 'missingConfirmation', id: update.id});
        continue;
      }

      recordWrite(update, row, receipt);
      mergeConfirmed(row, receipt.issues);
    }
  }

  async function send(updates: PreparedUpdate[], receipt: WriteReceipt) {
    // Lunch Money requires individual writes for split and grouped rows.
    const batches = Map.groupBy(updates, ({id, original}, index) =>
      isSplitOrGrouped(original) ? id : `bulk:${Math.floor(index / 500)}`,
    );

    for (const batch of batches.values()) {
      let confirmed: Row[];
      try {
        confirmed = await source.update(
          batch.map(({id, patch, addTags}) => ({id, patch, addTags})),
        );
      } catch (error) {
        receipt.issues.push({
          kind: 'requestFailed',
          operation: 'write',
          ids: batch.map(({id}) => id),
          error,
        });
        break;
      }

      recordConfirmedWrites(batch, confirmed, receipt);

      if (receipt.issues.length) {
        break;
      }
    }
  }

  function prepareWrites(updates: EditUpdate[], kind: EditKind) {
    const alreadySatisfied: WriteReceipt['alreadySatisfied'] = new Map();
    const issues: WriteIssue[] = [];
    const prepared: PreparedUpdate[] = [];
    for (const update of updates) {
      const original = rows.get(update.id);
      if (!original) {
        issues.push({kind: 'unavailable', id: update.id});
        continue;
      }

      const {patch, satisfied, conflicts} = compareWrite(update, original, kind);
      if (satisfied.length) {
        alreadySatisfied.set(update.id, satisfied);
      }
      if (conflicts.length) {
        issues.push({kind: 'conflict', id: update.id, fields: conflicts});
      }
      if (patch) {
        const tags = patch.tag_ids && tagChanges(original.tag_ids, patch.tag_ids);
        prepared.push({
          id: update.id,
          patch,
          original,
          addTags: tags && !tags.removed.length ? tags.added : undefined,
        });
      }
    }

    return {prepared, issues, alreadySatisfied};
  }

  async function persist(edit: Edit, kind: EditKind): Promise<WriteReceipt> {
    const updates = edit.changes.map(change => editUpdate(change, kind));
    const refreshIds = updates
      .filter(({patch}) => kind !== 'save' || patch.tag_ids !== undefined)
      .map(({id}) => id);
    const receipt: WriteReceipt = {
      written: [],
      alreadySatisfied: new Map(),
      issues: await reconcile(refreshIds),
    };
    if (receipt.issues.length) {
      return receipt;
    }

    const {prepared, issues, alreadySatisfied} = prepareWrites(updates, kind);
    receipt.issues = issues;
    receipt.alreadySatisfied = alreadySatisfied;

    if (!receipt.issues.length) {
      await send(prepared, receipt);
    }
    return receipt;
  }

  return {persist, refreshRows: reconcile};
}
