import {useState} from 'react';

import {
  currentMonth,
  canEditRow,
  transactionRef,
  monthLabel,
  shiftMonth,
  type Range,
} from '../data/api';
import {RangeEditor} from '../editors/Editors';
import {TransactionEditor} from '../editors/TransactionEditor';
import {groupCommands} from '../transactions/groupCommands';
import {editTitle, transactionCountLabel} from '../transactions/transactionActions';
import {
  facetLabels,
  filterCommands,
  sortCommands,
  tableCommand,
  transactionCommands,
} from '../transactions/transactionCommands';
import type {MultiValueFacet} from '../transactions/transactionView';
import {KeyboardShortcut} from '../ui/KeyboardShortcut';
import {CommandList, Picker, useInitialFocus} from '../ui/Palette';
import {shortcuts} from '../ui/shortcuts';
import ui from '../ui/ui.module.css';

import {ShortcutHelp} from './ShortcutHelp';
import type {WorkspaceData} from './useWorkspaceData';
import type {Overlay, WorkspaceEditors, WorkspaceSurfaces} from './useWorkspaceSurfaces';

export function workspaceModal({
  data,
  surfaces,
  editors,
  month,
  go,
  range,
  widen,
  live,
  connect,
}: {
  data: WorkspaceData;
  surfaces: WorkspaceSurfaces;
  editors: WorkspaceEditors;
  month: string;
  go: (month: string) => void;
  range: Range;
  widen: (range: Range) => void;
  live: boolean;
  connect: (token?: string) => void;
}) {
  const {metadata, choices, load, edits, view, payees, postedRowsByRef} = data;
  const {filters, search, gridSort, visible} = view;
  const {palette, overlay, grid, open, close} = surfaces;
  const {focusedRow, selectedRows} = grid;
  const {clearFilters, changeRows, saveGroup, showEditor, review, undo} = editors;
  if (!overlay) {
    return;
  }
  const overlayTargets =
    overlay.kind === 'edit'
      ? overlay.ids.flatMap(id => {
          const row = postedRowsByRef.get(id);
          return row ? [row] : [];
        })
      : [];

  const clearFiltersCommand = tableCommand('clear', clearFilters);
  const globalCommands = [
    tableCommand('filter', () => open({kind: 'filters'}), {
      items: buildFilterCommands,
      search: 'inline',
    }),
    clearFiltersCommand,
    tableCommand('sort', () => open({kind: 'sort'}), {
      items: buildSortCommands,
      search: 'inline',
    }),
    tableCommand('search', () => open({kind: 'search'})),
    tableCommand('previous', () => go(shiftMonth(month, -1))),
    tableCommand('next', () => go(shiftMonth(month, 1))),
    tableCommand('month', () => open({kind: 'month'})),
    tableCommand('current', () => go(currentMonth())),
    ...(edits.canUndo
      ? [
          tableCommand('undo', () => {
            close();
            undo();
          }),
        ]
      : []),
    ...(edits.canRedo
      ? [
          tableCommand('redo', () => {
            close();
            edits.replay('redo');
          }),
        ]
      : []),
  ];

  function commandTargets() {
    if (selectedRows.length) {
      return selectedRows;
    }
    return palette
      ? visible.filter(row => transactionRef(row) === palette.origin.target)
      : focusedRow
        ? [focusedRow]
        : [];
  }

  const actionRows = commandTargets();
  const editableRows = actionRows.filter(canEditRow);
  const commandItems = !load.isPending
    ? [
        ...transactionCommands(
          editableRows,
          field => showEditor(field, editableRows),
          status => review(status, editableRows),
        ),
        ...groupCommands(actionRows, saveGroup),
      ]
    : [];

  function chooseFacet(facet: MultiValueFacet, id: string) {
    view.chooseFacet(facet, id);
    close();
  }

  function buildFilterCommands() {
    return filterCommands(
      choices,
      filters,
      {
        openFacet: facet => open({kind: 'facet', facet}),
        chooseFacet,
        toggleFacet: view.toggleFacet,
        chooseReview: status => {
          view.setReview(status);
          close();
        },
      },
      clearFiltersCommand,
    );
  }

  function buildSortCommands() {
    return sortCommands(gridSort, Boolean(search), sort => {
      view.setSort(sort);
      close();
    });
  }

  function renderOverlay(current: Overlay) {
    switch (current.kind) {
      case 'commands':
        return {
          title: 'Commands',
          body: <CommandList items={[...commandItems, ...globalCommands]} />,
        };
      case 'sort':
        return {
          title: 'Sort by',
          back: () => open({kind: 'commands'}),
          body: <CommandList items={buildSortCommands()} />,
        };
      case 'filters':
        return {
          title: 'Filter',
          back: () => open({kind: 'commands'}),
          body: <CommandList items={buildFilterCommands()} />,
        };
      case 'facet': {
        const {facet} = current;
        const checked = filters[facet];
        const items = choices[facet].map(choice => ({
          ...choice,
          mark: checked.includes(choice.id)
            ? ('checked' as const)
            : ('unchecked' as const),
        }));

        return {
          title: `Filter by ${facetLabels[facet].toLowerCase()}`,
          back: () => open({kind: 'filters'}),
          body: (
            <Picker
              title={`Search ${facetLabels[facet].toLowerCase()}`}
              items={items}
              choose={id => chooseFacet(facet, id)}
              modifierToggle={id => view.toggleFacet(facet, id)}
              footer={
                <>
                  <small>
                    <KeyboardShortcut binding={shortcuts.toggleFilterValue} /> toggles
                    values
                  </small>
                  <button type="button" onClick={close}>
                    Done
                  </button>
                </>
              }
            />
          ),
        };
      }
      case 'month':
        return {
          title: 'Go to month',
          body: (
            <Picker
              title="Search months"
              items={Array.from({length: 180}, (_, index) => {
                const id = shiftMonth(currentMonth(), 12 - index);
                return {id, label: monthLabel(id), aliases: [id]};
              })}
              choose={go}
            />
          ),
        };
      case 'search':
        return {
          title: 'Search',
          body: (
            <SearchEditor
              value={search}
              count={visible.length}
              range={range}
              pending={load.isPending}
              update={view.setSearch}
              done={close}
              wider={() => open({kind: 'range'})}
            />
          ),
        };
      case 'range':
        return {
          title: 'Search a wider date range',
          back: () => open({kind: 'search'}),
          body: (
            <RangeEditor
              range={range}
              apply={next => {
                widen(next);
                grid.reset();
                open({kind: 'search'});
              }}
            />
          ),
        };
      case 'connect':
        return {
          title: 'Connect Lunch Money',
          body: <Connect connect={connect} live={live} />,
        };
      case 'shortcuts':
        return {
          title: 'Keyboard shortcuts',
          body: <ShortcutHelp />,
        };
      case 'edit': {
        const {field} = current;
        return {
          title: overlayTargets.length
            ? `${editTitle(field, overlayTargets.length > 1)} · ${transactionCountLabel(overlayTargets.length)}`
            : 'Transaction unavailable',
          body: (
            <TransactionEditor
              field={field}
              rows={overlayTargets}
              metadata={metadata}
              payees={payees}
              save={(label, patch) => changeRows(label, overlayTargets, patch)}
              close={close}
            />
          ),
        };
      }
    }
  }
  return renderOverlay(overlay);
}

export type WorkspaceModal = ReturnType<typeof workspaceModal>;

function SearchEditor({
  value,
  update,
  done,
  wider,
  range,
  count,
  pending,
}: {
  value: string;
  update: (value: string) => void;
  done: () => void;
  wider: () => void;
  range: Range;
  count: number;
  pending: boolean;
}) {
  const input = useInitialFocus<HTMLInputElement>();
  return (
    <form
      className={ui.editor}
      onSubmit={event => {
        event.preventDefault();
        done();
      }}
    >
      <label>
        Payee, bank descriptor, or notes
        <input ref={input} value={value} onChange={event => update(event.target.value)} />
      </label>
      <p role="status">
        {range.start} – {range.end} ·{' '}
        {pending ? 'Loading…' : transactionCountLabel(count)}
      </p>
      <div className={ui.controls}>
        <button type="submit">Show results</button>
        <button type="button" onClick={wider}>
          Search a wider date range
        </button>
      </div>
    </form>
  );
}

function Connect({connect, live}: {connect: (token?: string) => void; live: boolean}) {
  const [token, setToken] = useState('');
  return (
    <form
      className={ui.editor}
      onSubmit={event => {
        event.preventDefault();
        if (token.trim()) {
          connect(token.trim());
        }
      }}
    >
      <label>
        Lunch Money API token
        <input
          type="password"
          autoComplete="off"
          value={token}
          onChange={event => setToken(event.target.value)}
        />
      </label>
      <p>
        This browser saves your token for this site and sends it directly to Lunch Money.
        Disconnect clears the saved token.
      </p>
      <div className={ui.controls}>
        <button type="submit" disabled={!token.trim()}>
          Connect
        </button>
        {live && (
          <button type="button" onClick={() => connect()}>
            Disconnect
          </button>
        )}
      </div>
    </form>
  );
}
