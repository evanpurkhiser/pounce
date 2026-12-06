import type {Row} from './api';
import {editUpdate, resolvePatch, type FieldEdit, type EditOp} from './editChanges';
import type {GroupEdit} from './groupMembership';

export type TransactionEdit = FieldEdit | GroupEdit;

export function projectRows(
  jobs: ReadonlyArray<{operation: EditOp; edit: TransactionEdit}>,
  rows: Row[],
) {
  if (!jobs.length) {
    return rows;
  }

  const updates = Map.groupBy(
    jobs.flatMap(({operation, edit}) =>
      edit.kind === 'fields'
        ? edit.changes.map(change => editUpdate(change, operation))
        : [],
    ),
    ({id}) => id,
  );
  return rows.map(
    row =>
      updates
        .get(row.id)
        ?.reduce(
          (current, update) => ({...current, ...resolvePatch(update, current)}),
          row,
        ) ?? row,
  );
}
