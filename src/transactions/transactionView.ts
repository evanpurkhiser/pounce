import {accountKey, inRange, type Metadata, type Range, type Row} from '../data/api';
import {categoriesFor} from '../data/categories';
import {rank} from '../ui/search';

import {defaultSort, sortTransactions, type SortDescriptor} from './sorting';
import type {ReviewStatus} from './transactionActions';

export const multiValueFacets = ['category', 'tag', 'account'] as const;
export type MultiValueFacet = (typeof multiValueFacets)[number];
export type Facet = 'review' | MultiValueFacet;

export type TransactionFilters = Record<MultiValueFacet, readonly string[]> & {
  review: ReviewStatus | null;
};

export function selectTransactions(
  rows: Row[],
  range: Range,
  filters: TransactionFilters,
  search: string,
  sort: SortDescriptor | null,
  metadata?: Metadata,
) {
  const matchesCategory = categoriesFor(metadata?.categories).matcher(filters.category);
  const tags = new Set(filters.tag.map(Number));
  const accounts = new Set(filters.account);
  const matches = rows.filter(
    row =>
      inRange(row.date, range) &&
      matchesCategory(row.category_id) &&
      (!tags.size || row.tag_ids.some(id => tags.has(id))) &&
      (!accounts.size || accounts.has(accountKey(row))) &&
      (!filters.review || filters.review === row.status),
  );

  if (!search) {
    return sortTransactions(matches, sort ?? defaultSort, metadata);
  }

  // Unsorted search uses newest first as the relevance tiebreaker.
  const candidates = sort ? matches : sortTransactions(matches, defaultSort, metadata);
  const results = rank(
    candidates.map(row => ({
      row,
      label: row.payee,
      aliases: [row.original_name ?? '', row.notes ?? ''],
    })),
    search,
  ).map(item => item.row);
  return sort ? sortTransactions(results, sort, metadata) : results;
}
