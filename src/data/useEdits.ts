import {useEffect, useMemo, useSyncExternalStore} from 'react';

import {toast} from 'sonner';

import type {Row} from './api';
import {message} from './editChanges';
import {pendingEdits, projectedHistory, type EditIssue} from './editQueue';
import type {Session} from './session';

function issueMessage(issue: EditIssue): string {
  switch (issue.kind) {
    case 'unavailable':
      return `Transaction #${issue.id} is unavailable.`;
    case 'groupUnavailable':
      return 'The transaction group is unavailable.';
    case 'missingConfirmation':
      return `Missing write confirmation for #${issue.id}.`;
    case 'conflict':
      return `Transaction #${issue.id} changed in Lunch Money (${issue.fields.join(', ')}).`;
    case 'differentValue':
      return `#${issue.id} returned a different value from Lunch Money (${issue.fields.join(', ')}).`;
    case 'requestFailed': {
      const ids = issue.ids.map(id => `#${id}`).join(', ');
      return issue.operation === 'read'
        ? `Could not read ${ids} from Lunch Money. ${message(issue.error)}`
        : `${ids} · ${message(issue.error)}`;
    }
    case 'cacheUpdateFailed':
      return `Could not update transaction #${issue.id} locally. ${message(issue.error)}`;
    case 'unexpectedFailure':
      return message(issue.error);
    case 'discarded':
      return `${issue.count} queued ${issue.count === 1 ? 'edit was' : 'edits were'} discarded.`;
    case 'refreshFailed':
      return `Could not refresh transactions. ${issue.issues.map(issueMessage).join(' ')}`;
  }
}

export function useEdits({edits}: Session, rows: Row[], currency?: Row['currency']) {
  const state = useSyncExternalStore(edits.subscribe, edits.getState);
  const {phase, issues} = state;
  const restoringSelection = pendingEdits(state).some(
    ({operation, edit}) =>
      operation === 'undo' && edit.kind === 'membership' && Boolean(edit.selection),
  );
  const history = useMemo(() => projectedHistory(state), [state]);
  const visibleRows = useMemo(
    () => edits.project(rows, currency, state),
    [edits, rows, currency, state],
  );

  useEffect(() => {
    let previous = edits.getState().completion;
    return edits.subscribe(() => {
      const result = edits.getState().completion;
      if (!result || result === previous) {
        return;
      }
      previous = result;
      const {
        operation,
        label,
        result: {applied, savedCount, interruptedLabel, issues},
      } = result;
      if (applied && interruptedLabel && issues.length) {
        toast.warning(interruptedLabel, {
          description: 'Undo is available for confirmed changes.',
        });
      } else if (applied && operation === 'save') {
        toast.success(label, {
          description:
            savedCount === undefined
              ? undefined
              : savedCount +
                (savedCount === 1 ? ' transaction saved' : ' transactions saved'),
        });
      } else if (applied) {
        toast.success(operation === 'undo' ? 'Undo complete' : 'Redo complete', {
          description: label,
        });
      } else if (!issues.length) {
        toast.info('No changes to save.');
      }
    });
  }, [edits]);

  return {
    busy: phase.kind !== 'idle',
    restoringSelection,
    rows: visibleRows,
    issues: issues.map(issueMessage),
    clearIssues: edits.clearIssues,
    canUndo: history.undo.length > 0,
    canRedo: history.redo.length > 0,
    save: edits.save,
    replay: edits.replay,
  };
}
