import {QueryClient} from '@tanstack/react-query';

import type {DataSource} from './api';
import {partitionReplay, type Edit, type EditKind} from './editChanges';
import {createEditQueue, type EditResult} from './editQueue';
import {createTransactionRows} from './transactionRows';
import {createTransactionWriter} from './transactionWrites';

export function createSession(source: DataSource) {
  const query = new QueryClient({
    defaultOptions: {
      queries: {retry: false, staleTime: 30_000, refetchOnWindowFocus: false},
    },
  });
  const {rows, loadPage, applyPages, mergeRow, withWrite} = createTransactionRows(source);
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

  async function persistFields(edit: Edit, kind: EditKind): Promise<EditResult> {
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

  const edits = createEditQueue({
    persist: persistFields,
    recover: edit =>
      invalidateAfterWrite(() => writer.refreshRows(edit.changes.map(({id}) => id))),
  });
  return {source, query, rows, loadPage, applyPages, edits};
}

export type Session = ReturnType<typeof createSession>;
export {message} from './editChanges';
