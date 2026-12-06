import {useMemo} from 'react';

import {useLiveQuery} from '@tanstack/react-db';
import {useQuery} from '@tanstack/react-query';

import {transactionRef, type Range} from '../data/api';
import type {Session} from '../data/session';
import {useEdits} from '../data/useEdits';
import {useTransactionPages} from '../data/useTransactionPages';
import {reviews} from '../transactions/transactionCommands';
import {TransactionTag} from '../transactions/TransactionTag';
import type {Facet} from '../transactions/transactionView';
import {useTransactionView} from '../transactions/useTransactionView';

export function useWorkspaceData(session: Session, range: Range) {
  const {
    data: metadata,
    isError: metadataFailed,
    error: metadataError,
    refetch: refetchMetadata,
  } = useQuery({
    queryKey: ['metadata'],
    queryFn: ({signal}) => session.source.metadata(signal),
  });
  const load = useTransactionPages(session, range);
  const {data: allRows = []} = useLiveQuery(session.rows);
  const edits = useEdits(session, allRows, metadata?.currency);
  const postedRows = useMemo(
    () => edits.rows.filter(row => !row.is_pending),
    [edits.rows],
  );
  const postedRowsByRef = useMemo(
    () => new Map(postedRows.map(row => [transactionRef(row), row])),
    [postedRows],
  );
  const choices = useMemo(
    () => ({
      review: reviews,
      category: metadata?.categories.filterChoices ?? [],
      tag:
        metadata?.tags
          .toSorted((a, b) => a.label.localeCompare(b.label))
          .map(tag => ({...tag, labelContent: <TransactionTag {...tag} />})) ?? [],
      account: metadata?.accounts ?? [],
    }),
    [metadata],
  );
  const lookUp = (facet: Facet, id: string) =>
    choices[facet].find(choice => choice.id === id)?.label ?? id;
  const view = useTransactionView(postedRows, range, metadata);
  // TODO: Index historical payees per budget and persist the index and sync cursor in IndexedDB.
  const payees = useMemo(
    () => [...new Set(postedRows.map(row => row.payee))].sort(),
    [postedRows],
  );
  return {
    metadata,
    metadataFailed,
    metadataError,
    refetchMetadata,
    load,
    edits,
    postedRowsByRef,
    choices,
    lookUp,
    view,
    payees,
  };
}

export type WorkspaceData = ReturnType<typeof useWorkspaceData>;
