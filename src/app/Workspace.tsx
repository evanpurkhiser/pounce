import {useRef, useState} from 'react';

import {
  ChevronLeft,
  ChevronRight,
  Filter as FilterIcon,
  Search,
  Wallet,
} from 'lucide-react';

import {Budget} from '../budget/Budget';
import {currentMonth, monthLabel, monthRange, shiftMonth, type Range} from '../data/api';
import {message, type Session} from '../data/session';
import {TransactionEditor} from '../editors/TransactionEditor';
import {Grid} from '../transactions/Grid';
import {transactionCountLabel} from '../transactions/transactionActions';
import {KeyboardShortcut} from '../ui/KeyboardShortcut';
import {shortcuts} from '../ui/shortcuts';
import ui from '../ui/ui.module.css';

import styles from './App.module.css';
import {useWorkspaceData, type WorkspaceData} from './useWorkspaceData';
import {useWorkspaceShortcuts} from './useWorkspaceShortcuts';
import {useWorkspaceSurfaces, workspaceEditors} from './useWorkspaceSurfaces';
import {WorkspaceOverlays} from './WorkspaceOverlays';
import {workspaceModal} from './workspacePalette';

function WorkspaceStatus({data, undo}: {data: WorkspaceData; undo: () => void}) {
  const {edits, load, view} = data;

  return (
    <>
      <footer className={`${ui.controls} ${styles.status}`}>
        <span role="status">
          {edits.busy
            ? 'Saving…'
            : load.isPending
              ? 'Loading transactions…'
              : transactionCountLabel(view.visible.length)}
        </span>
        {edits.canUndo && (
          <button type="button" onClick={undo}>
            Undo
          </button>
        )}
        {edits.canRedo && (
          <button type="button" onClick={() => edits.replay('redo')}>
            Redo
          </button>
        )}
      </footer>
      {edits.issues.length > 0 && (
        <div className={styles.warning} role="alert">
          <button type="button" onClick={edits.clearIssues}>
            Dismiss
          </button>
          {edits.issues.map(issue => (
            <p key={issue}>{issue}</p>
          ))}
        </div>
      )}
    </>
  );
}

export function Workspace({
  session,
  live,
  connect,
}: {
  session: Session;
  live: boolean;
  connect: (token?: string) => void;
}) {
  const [month, setMonth] = useState(currentMonth);
  const [customRange, setCustomRange] = useState<Range>();

  const [budgetOpen, setBudgetOpen] = useState(true);
  const budgetButton = useRef<HTMLButtonElement>(null);
  const range = customRange ?? monthRange(month);
  const data = useWorkspaceData(session, range);
  const surfaces = useWorkspaceSurfaces(data);
  const editors = workspaceEditors(data, surfaces);
  const {metadata, metadataFailed, metadataError, refetchMetadata, load, view, lookUp} =
    data;
  const {gridSort, search, visible} = view;
  const {
    palette,
    grid,
    suspended,
    inlineEditor,
    cellEditor,
    editorRow,
    commandButton,
    setSurface,
    open,
    close,
  } = surfaces;
  const {showEditor, finishInline, closeCellEditor, changeRows} = editors;
  const {selectedRows} = grid;

  function go(next: string) {
    setMonth(next);
    setCustomRange(undefined);
    grid.reset();
    if (palette) {
      close();
    } else {
      setSurface(undefined);
    }
  }

  function toggleBudget() {
    if (budgetOpen && document.activeElement?.closest('#monthly-budget')) {
      budgetButton.current?.focus({preventScroll: true});
    }
    setBudgetOpen(open => !open);
  }

  useWorkspaceShortcuts({data, surfaces, editors, month, go, toggleBudget});
  const modal = workspaceModal({
    data,
    surfaces,
    editors,
    month,
    go,
    range,
    widen: setCustomRange,
    live,
    connect,
  });
  return (
    <>
      <header className={styles.top}>
        <strong>Pounce</strong>
        <span>{live ? 'Lunch Money' : 'Sample data'}</span>
        <button type="button" onClick={() => open({kind: 'connect'})}>
          {live ? 'Connection' : 'Connect Lunch Money'}
        </button>
        <button type="button" onClick={() => open({kind: 'shortcuts'})}>
          Shortcuts <KeyboardShortcut binding={shortcuts.help} />
        </button>
        <button
          type="button"
          ref={commandButton}
          onMouseDown={event => {
            if (event.button === 0 && !suspended && grid.focusedRow) {
              event.preventDefault();
            }
          }}
          onClick={() => open({kind: 'commands'})}
        >
          Commands <KeyboardShortcut binding={shortcuts.commands} />
        </button>
      </header>
      <main className={styles.layout}>
        <section className={styles.workspace} aria-labelledby="title">
          <h1 id="title">Transactions</h1>
          <div className={`${ui.controls} ${styles.transactionToolbar}`}>
            <button
              type="button"
              onClick={() => go(shiftMonth(month, -1))}
              aria-label="Previous month"
              aria-keyshortcuts={!suspended ? shortcuts.previousMonth : undefined}
            >
              <ChevronLeft className={ui.actionIcon} aria-hidden />
            </button>
            <button type="button" onClick={() => open({kind: 'month'})}>
              {monthLabel(month)}
            </button>
            <button
              type="button"
              onClick={() => go(shiftMonth(month, 1))}
              aria-label="Next month"
              aria-keyshortcuts={!suspended ? shortcuts.nextMonth : undefined}
            >
              <ChevronRight className={ui.actionIcon} aria-hidden />
            </button>
            <button type="button" onClick={() => open({kind: 'filters'})}>
              <FilterIcon className={ui.actionIcon} aria-hidden />
              Filter
            </button>
            <button type="button" onClick={() => open({kind: 'search'})}>
              <Search className={ui.actionIcon} aria-hidden />
              Search
            </button>
            <button
              ref={budgetButton}
              type="button"
              aria-expanded={budgetOpen}
              aria-controls="monthly-budget"
              aria-keyshortcuts={shortcuts.budget}
              onClick={toggleBudget}
            >
              <Wallet className={ui.actionIcon} aria-hidden />
              Budget
            </button>
            {selectedRows.length > 0 && (
              <div className={styles.selectionToolbar}>
                <span role="status">
                  {transactionCountLabel(selectedRows.length)} selected
                </span>
                <button type="button" onClick={() => open({kind: 'commands'})}>
                  Selection actions
                </button>
                <button type="button" onClick={grid.clearSelection}>
                  Clear selection
                </button>
              </div>
            )}
          </div>
          <div className={`${ui.controls} ${styles.chips}`} aria-label="Active filters">
            {view.activeFilters.map(({facet, id}) => (
              <button
                type="button"
                key={facet + id}
                onClick={() => view.toggleFacet(facet, id)}
                aria-label={`Remove filter ${lookUp(facet, id)}`}
              >
                {lookUp(facet, id)} ×
              </button>
            ))}
            {search && (
              <button
                type="button"
                onClick={() => view.setSearch('')}
                aria-label="Clear search"
              >
                Search: {search} ×
              </button>
            )}
            {customRange && (
              <button
                type="button"
                onClick={() => go(month)}
                aria-label="Return to month"
              >
                {range.start} – {range.end} ×
              </button>
            )}
          </div>
          {metadataFailed && (
            <p role="alert">
              {message(metadataError)}{' '}
              <button type="button" onClick={() => void refetchMetadata()}>
                Retry metadata
              </button>
            </p>
          )}
          {load.isError && (
            <p role="alert">
              {message(load.error)}{' '}
              <button type="button" onClick={() => void load.retry()}>
                Retry transactions
              </button>
            </p>
          )}
          <Grid
            rows={visible}
            sort={gridSort}
            onSort={view.setSort}
            interaction={grid}
            open={(field, row) => showEditor(field, [row])}
            closeCellEditor={closeCellEditor}
            cellEditor={
              cellEditor &&
              editorRow && {
                ...cellEditor,
                content: (
                  <TransactionEditor
                    key={cellEditor.field + cellEditor.id}
                    field={cellEditor.field}
                    rows={[editorRow]}
                    metadata={metadata}
                    payees={data.payees}
                    close={() => closeCellEditor(true)}
                    save={(label, patch) => {
                      closeCellEditor(true);
                      changeRows(label, [editorRow], patch);
                    }}
                  />
                ),
              }
            }
            inlineEditor={
              inlineEditor && {
                ...inlineEditor,
                payees: data.payees,
                apply: finishInline,
                cancel: () => finishInline(),
                leave: value => finishInline(value, false),
              }
            }
            metadata={metadata}
            loading={load.isPending}
          />
          <WorkspaceStatus data={data} undo={editors.undo} />
        </section>
        <Budget
          session={session}
          month={month}
          metadata={metadata}
          hidden={!budgetOpen}
        />
      </main>
      <WorkspaceOverlays surfaces={surfaces} modal={modal} />
    </>
  );
}
