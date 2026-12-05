import {useHotkeys} from '@tanstack/react-hotkeys';

import {currentMonth, shiftMonth} from '../data/api';
import {groupCommands} from '../transactions/groupCommands';
import {
  editActions,
  reviewShortcut,
  reviewStatusFor,
} from '../transactions/transactionActions';
import {shortcuts} from '../ui/shortcuts';

import type {WorkspaceData} from './useWorkspaceData';
import type {WorkspaceEditors, WorkspaceSurfaces} from './useWorkspaceSurfaces';

export function useWorkspaceShortcuts({
  data,
  surfaces,
  editors,
  month,
  go,
  toggleBudget,
}: {
  data: WorkspaceData;
  surfaces: WorkspaceSurfaces;
  editors: WorkspaceEditors;
  month: string;
  go: (month: string) => void;
  toggleBudget: () => void;
}) {
  const {
    edits,
    load,
    view: {visible},
  } = data;
  const {grid, suspended, open} = surfaces;
  const {keyboardTargets} = grid;
  const {clearFilters, review, saveGroup, showEditor, undo} = editors;
  const gridKeys = !suspended && grid.hasFocus;
  const canNavigateRows = !suspended && visible.length > 0;
  const enterGridKeys = canNavigateRows && !grid.hasFocus;
  const readyForEdit = !load.isPending;
  const {focusedRow, selectedRows} = grid;
  const groupTargets = selectedRows.length
    ? selectedRows
    : focusedRow
      ? [focusedRow]
      : [];
  const grouping = readyForEdit ? groupCommands(groupTargets, saveGroup) : [];
  useHotkeys([
    {
      hotkey: shortcuts.commands,
      callback: () => open({kind: 'commands'}),
      options: {enabled: !suspended},
    },
    {
      hotkey: shortcuts.undo,
      callback: undo,
      options: {enabled: edits.canUndo && !suspended},
    },
    {
      hotkey: shortcuts.redo,
      callback: () => edits.replay('redo'),
      options: {enabled: edits.canRedo && !suspended},
    },
    {
      hotkey: shortcuts.sort,
      callback: () => open({kind: 'sort'}),
      options: {enabled: !suspended},
    },
    {
      hotkey: shortcuts.filter,
      callback: () => open({kind: 'filters'}),
      options: {enabled: !suspended},
    },
    {hotkey: shortcuts.budget, callback: toggleBudget, options: {enabled: !suspended}},
    {
      hotkey: shortcuts.clearFilters,
      callback: clearFilters,
      options: {enabled: !suspended},
    },
    {
      hotkey: shortcuts.dismiss,
      callback: event => {
        if (grid.escape()) {
          event.preventDefault();
        }
      },
      options: {enabled: !suspended, preventDefault: false, stopPropagation: false},
    },
    {
      hotkey: shortcuts.help,
      callback: () => open({kind: 'shortcuts'}),
      options: {enabled: !suspended},
    },
    {
      hotkey: shortcuts.nextMonth,
      callback: () => go(shiftMonth(month, 1)),
      options: {enabled: !suspended},
    },
    {
      hotkey: shortcuts.previousMonth,
      callback: () => go(shiftMonth(month, -1)),
      options: {enabled: !suspended},
    },
    {
      hotkey: shortcuts.currentMonth,
      callback: () => go(currentMonth()),
      options: {enabled: !suspended},
    },
    {
      hotkey: shortcuts.pickMonth,
      callback: () => open({kind: 'month'}),
      options: {enabled: !suspended},
    },
    {
      hotkey: shortcuts.firstRow,
      callback: () => grid.jumpToEdge('first'),
      options: {enabled: canNavigateRows},
    },
    {
      hotkey: shortcuts.lastRow,
      callback: () => grid.jumpToEdge('last'),
      options: {enabled: canNavigateRows},
    },
    {
      hotkey: 'ArrowDown',
      callback: () => grid.move(1),
      options: {enabled: enterGridKeys},
    },
    {hotkey: 'ArrowUp', callback: () => grid.move(-1), options: {enabled: enterGridKeys}},
    {
      hotkey: shortcuts.halfPageDown,
      callback: () => grid.move(1, false, 0.5),
      options: {enabled: canNavigateRows, ignoreInputs: true},
    },
    {
      hotkey: shortcuts.halfPageUp,
      callback: () => grid.move(-1, false, 0.5),
      options: {enabled: canNavigateRows, ignoreInputs: true},
    },
    {
      hotkey: shortcuts.nextRow,
      callback: () => grid.move(1),
      options: {enabled: canNavigateRows},
    },
    {
      hotkey: shortcuts.previousRow,
      callback: () => grid.move(-1),
      options: {enabled: canNavigateRows},
    },
    {
      hotkey: shortcuts.extendSelectionDown,
      callback: () => grid.move(1, true),
      options: {enabled: gridKeys},
    },
    {
      hotkey: shortcuts.extendSelectionUp,
      callback: () => grid.move(-1, true),
      options: {enabled: gridKeys},
    },
    {
      hotkey: shortcuts.toggleSelection,
      callback: grid.toggleFocused,
      options: {enabled: gridKeys},
    },
    {
      hotkey: shortcuts.selectRange,
      callback: grid.extendToFocused,
      options: {enabled: gridKeys},
    },
    {
      hotkey: reviewShortcut,
      callback: () => {
        const rows = keyboardTargets();
        review(reviewStatusFor(rows), rows);
      },
      options: {enabled: !suspended && readyForEdit},
    },
    ...grouping.map(({shortcut, invoke}) => ({
      hotkey: shortcut,
      callback: invoke,
      options: {enabled: gridKeys, target: grid.bindings.ref, ignoreInputs: true},
    })),
    ...Object.values(editActions).map(({field, key}) => ({
      hotkey: key,
      callback: () => showEditor(field, keyboardTargets()),
      options: {enabled: !suspended && readyForEdit},
    })),
  ]);
}
