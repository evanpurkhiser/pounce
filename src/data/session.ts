import {LunchMoneyError} from '@lunch-money/lunch-money-js-v2';
import {captureException} from '@sentry/react';
import {QueryClient} from '@tanstack/react-query';

import type {DataSource, Row} from './api';
import {partitionReplay, type Edit, type EditKind} from './editChanges';
import {createEditQueue, pendingEdits, type EditResult} from './editQueue';
import {projectRows} from './transactionProjection';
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

  async function persistFields(edit: Edit, kind: EditKind): Promise<EditResult<Edit>> {
    const receipt = await invalidateAfterWrite(() => writer.persist(edit, kind));
    const {written, issues} = receipt;
    const failure = issues.find(issue => issue.kind === 'requestFailed');
    if (failure) {
      const {operation, error} = failure;
      const status = error instanceof LunchMoneyError ? error.status : undefined;
      captureException(new Error('Lunch Money transaction request failed'), {
        tags: {edit_kind: kind, operation, http_status: status},
        fingerprint: [
          'lunch-money-transaction-request',
          kind,
          operation,
          String(status ?? 'network'),
        ],
      });
    }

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

  const queue = createEditQueue<Edit>({
    persist: persistFields,
    recover: edit =>
      invalidateAfterWrite(() => writer.refreshRows(edit.changes.map(({id}) => id))),
  });
  const edits = {
    ...queue,
    save(edit: Edit) {
      if (edit.changes.length) {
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
