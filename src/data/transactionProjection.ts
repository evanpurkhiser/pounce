import {transactionRef, type Row, type TransactionRef} from './api';
import {editUpdate, resolvePatch, type Edit, type EditKind} from './editChanges';
import type {GroupEdit} from './groupMembership';
import {projectGroupRows, withGroupOrder} from './groupProjection';

export type TransactionEdit = Edit<TransactionRef> | GroupEdit;

export function projectRows(
  jobs: ReadonlyArray<{kind: EditKind; id: symbol; edit: TransactionEdit}>,
  rows: Row[],
  baseCurrency?: Row['currency'],
) {
  if (!jobs.length) {
    return rows.map(withGroupOrder);
  }

  if (!jobs.some(({edit}) => 'group' in edit)) {
    return projectFieldRows(jobs, rows).map(withGroupOrder);
  }

  // Undo can queue while the original group is still saving. The two drafts
  // cancel visually until the save supplies a confirmed membership to undo.
  const reversingDrafts = new Set(
    jobs.flatMap(({kind, id, edit}) =>
      kind === 'undo' && 'group' in edit && edit.group.kind !== 'membership' ? [id] : [],
    ),
  );
  return jobs
    .reduce((visible, job) => {
      const {kind, id, edit} = job;
      if (reversingDrafts.has(id)) {
        return visible;
      }

      return 'group' in edit
        ? projectGroupRows(visible, edit.group, kind, baseCurrency)
        : projectFieldRows([job], visible);
    }, rows)
    .map(withGroupOrder);
}

function projectFieldRows(
  jobs: ReadonlyArray<{kind: EditKind; edit: TransactionEdit}>,
  rows: Row[],
) {
  const ids = new Map(rows.map(row => [transactionRef(row), row.id]));
  const updates = Map.groupBy(
    jobs.flatMap(({kind, edit}) =>
      'changes' in edit ? edit.changes.map(change => editUpdate(change, kind)) : [],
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
