import {QueryClient} from '@tanstack/react-query';

import type {DataSource, Row} from './api';
import {
  partitionReplay,
  type FieldEdit,
  type EditOp,
  type WriteIssue,
} from './editChanges';
import {createEditQueue, pendingEdits, type EditResult} from './editQueue';
import type {GroupEdit} from './groupMembership';
import {persistGroupEdit} from './transactionGroups';
import {projectRows, type TransactionEdit} from './transactionProjection';
import {createTransactionRows} from './transactionRows';
import {createTransactionWriter} from './transactionWrites';

export function createSession(source: DataSource) {
  const query = new QueryClient({
    defaultOptions: {
      queries: {retry: false, staleTime: 30_000, refetchOnWindowFocus: false},
    },
  });
  const {rows, loadPage, applyPages, mergeRow, removeRow, withWrite} =
    createTransactionRows(source);
  const writer = createTransactionWriter(source, {
    get: id => rows.get(id),
    merge: mergeRow,
  });

  function invalidateAfterWrite<T>(work: () => Promise<T>) {
    return withWrite(() =>
      work().finally(() => {
        void query.invalidateQueries({queryKey: ['budget']});
        void query.invalidateQueries({queryKey: ['transactions'], refetchType: 'none'});
      }),
    );
  }

  async function persistFields(
    edit: FieldEdit,
    op: EditOp,
  ): Promise<EditResult<FieldEdit>> {
    const receipt = await invalidateAfterWrite(() => writer.persist(edit, op));
    const {written, issues} = receipt;
    if (op === 'save') {
      return {
        applied: written.length ? {...edit, changes: written} : undefined,
        savedCount: written.length,
        issues,
      };
    }

    const {moved, remaining} = partitionReplay(edit, receipt);
    return {
      applied: moved.length ? {...edit, changes: moved} : undefined,
      remaining: remaining.length ? {...edit, changes: remaining} : undefined,
      issues,
    };
  }

  function updateGroupRows(id: number, update: () => void): WriteIssue[] {
    try {
      update();
      return [];
    } catch (error) {
      return [{kind: 'cacheUpdateFailed', id, error}];
    }
  }

  function persistGroup(edit: GroupEdit, op: EditOp): Promise<EditResult<GroupEdit>> {
    return invalidateAfterWrite(async () => {
      const result = await persistGroupEdit(source, edit.group, op);
      const issues = [
        ...result.issues,
        ...result.removedParentIds.flatMap(id =>
          updateGroupRows(id, () => removeRow(id)),
        ),
        ...result.rows.flatMap(row => updateGroupRows(row.id, () => mergeRow(row))),
      ];
      return {
        applied: result.applied && {...edit, group: result.applied},
        remaining: result.remaining && {...edit, group: result.remaining},
        issues,
      };
    });
  }

  const queue = createEditQueue<TransactionEdit>({
    persist: (edit, op) =>
      edit.kind === 'membership' ? persistGroup(edit, op) : persistFields(edit, op),
    async recover(edit) {
      if (edit.kind === 'fields') {
        return invalidateAfterWrite(() =>
          writer.refreshRows(edit.changes.map(({id}) => id)),
        );
      }

      await query.invalidateQueries({queryKey: ['transactions']});
      return [];
    },
  });
  const edits = {
    ...queue,
    save(edit: TransactionEdit) {
      if (edit.kind === 'membership' || edit.changes.length) {
        queue.save(edit);
      }
    },
    project(rows: Row[], state = queue.getState()) {
      return projectRows(pendingEdits(state), rows);
    },
  };
  return {source, query, rows, loadPage, applyPages, edits};
}

export type Session = ReturnType<typeof createSession>;
export {message} from './editChanges';
