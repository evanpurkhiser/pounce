import {QueryClient} from '@tanstack/react-query';

import {
  existingGroupId,
  type DataSource,
  type GroupRef,
  type TransactionRef,
} from './api';
import {partitionReplay, type Edit, type EditKind, type WriteIssue} from './editChanges';
import {createEditQueue, type EditResult} from './editQueue';
import type {GroupEdit} from './groupMembership';
import {persistGroupEdit} from './transactionGroups';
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

  async function persistFields(edit: Edit, kind: EditKind) {
    const receipt = await invalidateAfterWrite(() => writer.persist(edit, kind));
    const {written, issues} = receipt;
    if (kind === 'save') {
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

  function persistGroup(
    edit: GroupEdit,
    kind: EditKind,
    bindings: ReadonlyMap<number, GroupRef>,
  ): Promise<EditResult> {
    return invalidateAfterWrite(async () => {
      const result = await persistGroupEdit(source, edit.group, kind, bindings);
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
        groupBindings: {removed: result.removedParentIds, confirmed: result.bindings},
        issues,
      };
    });
  }

  function resolveFields(
    edit: Edit<TransactionRef>,
    bindings: ReadonlyMap<number, GroupRef>,
  ) {
    const byRef = new Map([...bindings].map(([id, ref]) => [ref, id]));
    return edit.changes.flatMap(change => {
      const id =
        typeof change.id === 'number'
          ? change.id
          : (byRef.get(change.id) ?? existingGroupId(change.id));
      return id === undefined
        ? []
        : [{id, target: change.id, before: change.before, after: change.after}];
    });
  }

  async function persistTransactionEdit(
    edit: Edit<TransactionRef>,
    kind: EditKind,
    bindings: ReadonlyMap<number, GroupRef>,
  ): Promise<EditResult> {
    const resolved = resolveFields(edit, bindings);
    if (resolved.length !== edit.changes.length) {
      return {issues: [{kind: 'groupUnavailable'}]};
    }

    const changes = resolved.map(({id, before, after}) => ({id, before, after}));
    const targets = new Map(resolved.map(({id, target}) => [id, target]));
    const result = await persistFields({...edit, changes}, kind);
    const retarget = (saved?: Edit) =>
      saved && {
        ...saved,
        changes: saved.changes.map(change => ({
          ...change,
          id: targets.get(change.id) ?? change.id,
        })),
      };
    return {
      ...result,
      applied: retarget(result.applied),
      remaining: retarget(result.remaining),
    };
  }

  const edits = createEditQueue({
    persist: (edit, kind, bindings) =>
      'group' in edit
        ? persistGroup(edit, kind, bindings)
        : persistTransactionEdit(edit, kind, bindings),
    async recover(edit, bindings) {
      if ('changes' in edit) {
        const ids = resolveFields(edit, bindings).map(({id}) => id);
        return invalidateAfterWrite(() => writer.refreshRows(ids));
      }

      await query.invalidateQueries({queryKey: ['transactions']});
      return [];
    },
  });
  return {source, query, rows, loadPage, applyPages, edits};
}

export type Session = ReturnType<typeof createSession>;
export {message} from './editChanges';
