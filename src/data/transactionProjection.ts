import {transactionRef, type Row, type TransactionRef} from './api';
import {editUpdate, resolvePatch, type FieldEdit, type EditOp} from './editChanges';
import type {GroupEdit} from './groupMembership';
import {projectGroupRows, withGroupOrder} from './groupProjection';

export type TransactionEdit = FieldEdit<TransactionRef> | GroupEdit;

export function projectRows(
  jobs: ReadonlyArray<{operation: EditOp; id: symbol; edit: TransactionEdit}>,
  rows: Row[],
  baseCurrency?: Row['currency'],
) {
  if (!jobs.length) {
    return rows.map(withGroupOrder);
  }

  if (!jobs.some(({edit}) => edit.kind === 'membership')) {
    return projectFieldRows(jobs, rows).map(withGroupOrder);
  }

  // Undo can queue while the original group is still saving. The two drafts
  // cancel visually until the save supplies a confirmed membership to undo.
  const reversingDrafts = new Set(
    jobs.flatMap(({operation, id, edit}) =>
      operation === 'undo' &&
      edit.kind === 'membership' &&
      edit.group.kind !== 'membership'
        ? [id]
        : [],
    ),
  );
  return jobs
    .reduce((visible, job) => {
      const {operation, id, edit} = job;
      if (reversingDrafts.has(id)) {
        return visible;
      }

      return edit.kind === 'membership'
        ? projectGroupRows(visible, edit.group, operation, baseCurrency)
        : projectFieldRows([job], visible);
    }, rows)
    .map(withGroupOrder);
}

function projectFieldRows(
  jobs: ReadonlyArray<{operation: EditOp; edit: TransactionEdit}>,
  rows: Row[],
) {
  const ids = new Map(rows.map(row => [transactionRef(row), row.id]));
  const updates = Map.groupBy(
    jobs.flatMap(({operation, edit}) =>
      edit.kind === 'fields'
        ? edit.changes.map(change => editUpdate(change, operation))
        : [],
    ),
    ({id}) => (typeof id === 'number' ? id : ids.get(id)),
  );

  return rows.map(
    row =>
      updates.get(row.id)?.reduce(
        (current, update) => ({
          ...current,
          ...resolvePatch(update, current),
        }),
        row,
      ) ?? row,
  );
}
