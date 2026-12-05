import {createCollection, localOnlyCollectionOptions} from '@tanstack/db';

import {
  inRange,
  type DataSource,
  type Range,
  type Row,
  type TransactionPage,
} from './api';

type SessionPage = TransactionPage & {writeVersion: number; readVersion: number};

export function createTransactionRows(source: Pick<DataSource, 'transactionsPage'>) {
  const rows = createCollection(
    localOnlyCollectionOptions<Row, number>({getKey: row => row.id}),
  );
  // An in-flight month snapshot must never overwrite a newer local write.
  let writeVersion = 0;
  let nextReadVersion = 0;
  const appliedRanges = new Map<string, Range & {readVersion: number}>();
  let pending: Promise<unknown> | undefined;

  async function loadPage(
    range: Range,
    offset: number,
    signal: AbortSignal,
  ): Promise<SessionPage> {
    for (;;) {
      await pending?.catch(() => {});
      signal.throwIfAborted();
      const version = writeVersion;
      const readVersion = ++nextReadVersion;
      const page = await source.transactionsPage(range, offset, signal);
      signal.throwIfAborted();
      if (version === writeVersion) {
        return {...page, writeVersion: version, readVersion};
      }
    }
  }

  function applyPages(range: Range, pages: SessionPage[]) {
    // A snapshot that began before a local write or a newer overlapping read must be refreshed.
    if (!pages.length || pages.some(page => page.writeVersion !== writeVersion)) {
      return false;
    }

    const readVersion = Math.min(...pages.map(page => page.readVersion));
    for (const applied of appliedRanges.values()) {
      if (
        applied.start <= range.end &&
        range.start <= applied.end &&
        applied.readVersion > readVersion
      ) {
        return false;
      }
    }

    const fresh = new Map(
      pages.flatMap(page => page.rows.map(row => [row.id, row] as const)),
    );
    const removed = [...rows.values()].filter(
      row => inRange(row.date, range) && !fresh.has(row.id),
    );
    if (removed.length) {
      rows.delete(removed.map(row => row.id));
    }
    for (const row of fresh.values()) {
      mergeRow(row);
    }
    for (const [key, applied] of appliedRanges) {
      if (range.start <= applied.start && applied.end <= range.end) {
        appliedRanges.delete(key);
      }
    }
    appliedRanges.set(`${range.start}/${range.end}`, {...range, readVersion});
    return true;
  }

  function mergeRow(row: Row) {
    if (typeof row.group_parent_id === 'number') {
      removeRow(row.id);
      return;
    }

    if (rows.has(row.id)) {
      rows.update(row.id, draft => {
        Object.assign(draft, row);
      });
    } else {
      rows.insert(row);
    }
  }

  function removeRow(id: number) {
    if (rows.has(id)) {
      rows.delete(id);
    }
  }

  function withWrite<T>(work: () => Promise<T>) {
    if (pending) {
      return Promise.reject(new Error('An edit is still saving.'));
    }
    writeVersion++;
    const operation = work().finally(() => {
      writeVersion++;
      pending = undefined;
    });
    pending = operation;
    return operation;
  }

  return {rows, loadPage, applyPages, mergeRow, removeRow, withWrite};
}
