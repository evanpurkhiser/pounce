import {QueryClient} from '@tanstack/react-query';

import type {DataSource} from './api';
import {createEditQueue} from './editQueue';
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

  const edits = createEditQueue({
    persist: (edit, kind) => invalidateAfterWrite(() => writer.persist(edit, kind)),
    refreshRows: ids => invalidateAfterWrite(() => writer.refreshRows(ids)),
  });
  return {source, query, rows, loadPage, applyPages, edits};
}

export type Session = ReturnType<typeof createSession>;
export {message} from './editChanges';
