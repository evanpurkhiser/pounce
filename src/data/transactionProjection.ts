import type {Row} from './api';
import {editUpdate, resolvePatch, type Edit, type EditKind} from './editChanges';
import type {GroupEdit} from './groupMembership';

export type TransactionEdit = Edit | GroupEdit;

export function projectRows(
  jobs: ReadonlyArray<{kind: EditKind; edit: TransactionEdit}>,
  rows: Row[],
) {
  if (!jobs.length) {
    return rows;
  }

  const updates = Map.groupBy(
    jobs.flatMap(({kind, edit}) =>
      'changes' in edit ? edit.changes.map(change => editUpdate(change, kind)) : [],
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
