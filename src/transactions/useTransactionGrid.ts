import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type FocusEvent,
  type KeyboardEvent,
  type RefObject,
} from 'react';

import {
  money,
  transactionRef,
  type Metadata,
  type Row,
  type TransactionRef,
} from '../data/api';

import {
  emptySelection,
  restrictSelection,
  selectedKeys,
  selectRange,
  toggleRow,
} from './selection';
import {categoryName, transactionTags} from './sorting';
import type {Field} from './transactionActions';

function rowId(element: HTMLElement | null) {
  const id = element?.closest<HTMLElement>('[data-row-id]')?.dataset.rowId;
  return id === undefined ? undefined : Number(id);
}

function focusTarget(target?: HTMLElement | null) {
  if (!target || target === document.activeElement) {
    return;
  }
  target.focus({preventScroll: true});
  target.scrollIntoView({block: 'nearest', inline: 'nearest'});
}

function focusCell(row: HTMLTableRowElement | null, index: number) {
  const cell = row?.cells[index];
  focusTarget(
    cell?.querySelector<HTMLElement>('[data-grid-control]:not(:disabled)') ?? cell,
  );
}

function moveAlongRow(event: KeyboardEvent<HTMLDivElement>, target: HTMLElement) {
  const cell = target.closest<HTMLTableCellElement>('th,td');
  const row = target.closest<HTMLTableRowElement>('tr');
  const tabbing = event.key === 'Tab';
  if (
    !row ||
    (tabbing && !row.hasAttribute('data-row-id')) ||
    (!tabbing &&
      event.shiftKey &&
      target.matches('[aria-keyshortcuts~="Shift+ArrowLeft"]'))
  ) {
    return;
  }

  const forward = tabbing ? !event.shiftKey : event.key === 'ArrowRight';
  const index = cell
    ? cell.cellIndex + (forward ? 1 : -1)
    : forward
      ? 0
      : row.cells.length - 1;
  if (tabbing && !row.cells[index]) {
    return;
  }

  event.preventDefault();
  focusCell(row, index);
}

function moveToEdge(
  event: KeyboardEvent<HTMLDivElement>,
  row: HTMLTableRowElement | null,
  findEdge: (first: boolean) => HTMLTableRowElement | null,
) {
  const first = event.key === 'Home';
  if (event.metaKey || event.ctrlKey || !row) {
    event.preventDefault();
    const edge = findEdge(first);
    if (edge) {
      focusCell(edge, first ? 0 : edge.cells.length - 1);
    }
  } else {
    event.preventDefault();
    focusCell(row, first ? 0 : row.cells.length - 1);
  }
}

function pageRowDistance(
  fraction: number | undefined,
  focused: HTMLElement | null,
  viewport: HTMLElement | null,
) {
  if (!fraction) {
    return 1;
  }

  const row = focused?.closest<HTMLTableRowElement>('tr');
  if (!row || !viewport) {
    return 1;
  }

  const height = Math.min(viewport.clientHeight, window.innerHeight);
  return Math.max(1, Math.floor((height * fraction) / Math.max(1, row.offsetHeight)));
}

function verticalDestination(
  order: number[],
  from: number | undefined,
  direction: -1 | 1,
  distance: number,
) {
  const index = from === undefined ? -1 : order.indexOf(from);
  if (index < 0) {
    return {id: order[direction > 0 ? 0 : order.length - 1], fromFirstRow: false};
  }

  const next = Math.min(order.length - 1, Math.max(0, index + direction * distance));
  return {id: order[next], fromFirstRow: index === 0};
}

function useGridSelection(rows: Row[], retainSelection: boolean) {
  const [selection, setSelection] = useState(emptySelection);
  const keysById = useMemo(
    () => new Map(rows.map(row => [row.id, String(transactionRef(row))])),
    [rows],
  );
  const order = useMemo(() => [...keysById.values()], [keysById]);
  const visible = useMemo(() => new Set(order), [order]);
  const selected = useMemo(() => {
    const keys = selectedKeys(selection);
    return new Set([...keysById].flatMap(([id, key]) => (keys.has(key) ? [id] : [])));
  }, [selection, keysById]);
  useLayoutEffect(() => {
    if (!retainSelection) {
      setSelection(previous => restrictSelection(previous, visible));
    }
  }, [visible, retainSelection, selection]);

  function extend(from: number, to: number, moving: boolean) {
    const start = keysById.get(from);
    const end = keysById.get(to);
    if (start !== undefined && end !== undefined) {
      setSelection(previous => selectRange(previous, order, start, end, moving));
    }
  }

  function toggleTransaction(id: number, extendRange = false) {
    const key = keysById.get(id);
    if (key === undefined) {
      return;
    }

    if (extendRange) {
      extend(id, id, false);
    } else {
      setSelection(previous => toggleRow(previous, key));
    }
  }

  function selectAll(active: number | undefined) {
    setSelection({
      independent: visible,
      range: new Set(),
      anchor: active === undefined ? undefined : keysById.get(active),
    });
  }

  function toggleAll(active: number | undefined) {
    if (selected.size === order.length) {
      clearSelection();
    } else {
      selectAll(active);
    }
  }

  function endRange() {
    setSelection(previous =>
      previous.range.size
        ? {...previous, independent: selectedKeys(previous), range: new Set()}
        : previous,
    );
  }

  function clearSelection() {
    setSelection(emptySelection());
  }

  return {
    selected,
    toggleTransaction,
    selectAll,
    toggleAll,
    endRange,
    clearSelection,
    extend,
    restoreSelection: (keys: string[]) =>
      setSelection({independent: new Set(keys), range: new Set()}),
  };
}

function useGridFocus(
  rows: Row[],
  order: number[],
  visible: Set<number>,
  suspended: boolean,
  fallback: RefObject<HTMLElement | null>,
  saving: boolean,
) {
  const [active, setActive] = useState<number>();
  const [hasFocus, setHasFocus] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const tabStop = useRef<HTMLElement | null>(null);
  const rowToRestore = useRef<TransactionRef>(undefined);
  const pendingFocus = useRef<TransactionRef>(undefined);
  const focusVersion = useRef(0);
  const previousOrder = useRef<number[]>([]);
  const previousRefs = useRef(new Map<number, TransactionRef>());
  const rowElement = useCallback(
    (id?: number) =>
      id === undefined
        ? null
        : (ref.current?.querySelector<HTMLTableRowElement>(`[data-row-id="${id}"]`) ??
          null),
    [],
  );

  function revealEditorCell(id: number, field: Field) {
    const cell = rowElement(id)?.querySelector<HTMLElement>(
      `[data-editor-cell="${field}"]`,
    );
    cell?.scrollIntoView({block: 'nearest', inline: 'nearest'});
    return cell;
  }

  function focusedElement() {
    const element = document.activeElement;
    return element instanceof HTMLElement && ref.current?.contains(element)
      ? element
      : null;
  }

  function tableElement() {
    return ref.current?.querySelector<HTMLTableElement>('[role=grid]');
  }

  function setTabStop(target: HTMLElement) {
    if (tabStop.current === target) {
      return;
    }
    const previous = tabStop.current ?? tableElement();
    if (previous) {
      previous.tabIndex = -1;
    }
    target.tabIndex = 0;
    tabStop.current = target;
  }

  function focusRow(id?: number) {
    focusTarget(rowElement(id) ?? tableElement() ?? fallback.current);
  }

  useLayoutEffect(() => {
    const table = tableElement();
    if (
      table &&
      tabStop.current &&
      (!tabStop.current.isConnected || tabStop.current.matches(':disabled'))
    ) {
      setTabStop(table);
    }

    if (active !== undefined && !visible.has(active)) {
      const index = previousOrder.current.indexOf(active);
      const key = previousRefs.current.get(active);
      const replacement = rows.find(row => transactionRef(row) === key);
      const next =
        replacement?.id ?? order[Math.min(Math.max(0, index), order.length - 1)];
      setActive(next);

      const focused = document.activeElement;
      if (
        !suspended &&
        (hasFocus ||
          ref.current?.contains(focused) ||
          (replacement && focused === document.body))
      ) {
        const version = focusVersion.current;
        requestAnimationFrame(() => {
          const current = document.activeElement;
          if (
            version === focusVersion.current &&
            (current === document.body ||
              (current === focused && ref.current?.contains(current)))
          ) {
            focusRow(next);
          }
        });
      }
    }
    previousOrder.current = order;
    previousRefs.current = new Map(rows.map(row => [row.id, transactionRef(row)]));
  }, [visible, active, hasFocus, suspended, order, rows]);

  useLayoutEffect(() => {
    const id = rowToRestore.current;
    if (suspended || id === undefined) {
      return;
    }

    rowToRestore.current = undefined;
    const row = rows.find(row => transactionRef(row) === id);
    focusTarget(rowElement(row?.id) ?? fallback.current);
  }, [suspended, fallback, rowElement, rows]);

  useLayoutEffect(() => {
    const target = pendingFocus.current;
    if (suspended || target === undefined) {
      return;
    }

    const row = rows.find(row => transactionRef(row) === target);
    if (row || !saving) {
      pendingFocus.current = undefined;
    }
    if (row) {
      focusTarget(rowElement(row.id));
    } else if (!saving && document.activeElement === document.body) {
      focusTarget(fallback.current);
    }
  }, [suspended, rows, saving, rowElement, fallback]);

  function onFocusCapture(event: FocusEvent<HTMLDivElement>) {
    const target = event.target;
    if (!event.currentTarget.contains(target)) {
      return;
    }

    focusVersion.current++;
    setHasFocus(true);
    setActive(rowId(target));

    if (target === tableElement() && order.length) {
      focusRow(order[0]);
    } else if (!target.closest('form')) {
      setTabStop(target);
    }
  }

  function onBlurCapture(event: FocusEvent<HTMLDivElement>) {
    const container = event.currentTarget;
    if (!container.contains(event.relatedTarget)) {
      queueMicrotask(() => {
        if (!container.contains(document.activeElement)) {
          setHasFocus(false);
        }
      });
    }
  }

  return {
    active,
    hasFocus,
    ref,
    rowElement,
    revealEditorCell,
    focusWhenVisible: (target: TransactionRef) => {
      pendingFocus.current = target;
    },
    restoreRowFocus: (id: TransactionRef) => {
      rowToRestore.current = id;
    },
    tableElement,
    setTabStop,
    focusedElement,
    focusRow,
    resetActive: () => setActive(undefined),
    clearActive: () => {
      setHasFocus(false);
      setActive(undefined);
    },
    bindings: {ref, onFocusCapture, onBlurCapture},
  };
}

export function useTransactionGrid(
  rows: Row[],
  suspended: boolean,
  fallback: RefObject<HTMLElement | null>,
  metadata: Metadata | undefined,
  retainSelection: boolean,
  saving: boolean,
) {
  const order = useMemo(() => rows.map(row => row.id), [rows]);
  const visible = useMemo(() => new Set(order), [order]);
  const selection = useGridSelection(rows, retainSelection);
  const focus = useGridFocus(rows, order, visible, suspended, fallback, saving);
  const {
    active,
    hasFocus,
    ref,
    rowElement,
    tableElement,
    setTabStop,
    focusedElement,
    focusRow,
  } = focus;
  const {selected, toggleTransaction, clearSelection} = selection;
  const focusedRow = hasFocus ? rows.find(row => row.id === active) : undefined;
  const selectedRows = useMemo(
    () => rows.filter(row => selected.has(row.id)),
    [rows, selected],
  );

  function focusedTransaction() {
    const id = rowId(focusedElement());
    return rows.find(row => row.id === id);
  }

  function keyboardTargets() {
    const row = focusedTransaction();
    if (row) {
      return selectedRows.length ? selectedRows : [row];
    }
    return hasFocus ? selectedRows : [];
  }

  function focusVerticalDestination(
    id: number,
    cell: HTMLTableCellElement | null | undefined,
    toHeader: boolean,
  ) {
    if (!cell) {
      focusRow(id);
      return;
    }

    const row = toHeader ? (tableElement()?.tHead?.rows[0] ?? null) : rowElement(id);
    focusCell(row, cell.cellIndex);
  }

  function move(direction: -1 | 1, extend = false, pageFraction?: number) {
    if (!order.length) {
      return;
    }

    const focused = focusedElement();
    const cell = focused?.closest<HTMLTableCellElement>('th,td');
    if (cell?.closest('thead')) {
      if (direction > 0) {
        focusCell(rowElement(order[0]), cell.cellIndex);
      }
      return;
    }

    const from = rowId(focused);
    const distance = pageRowDistance(pageFraction, focused, ref.current);
    const {id: to, fromFirstRow} = verticalDestination(order, from, direction, distance);
    if (extend && from !== undefined && to !== from) {
      selection.extend(from, to, true);
    }

    const toHeader =
      direction < 0 && fromFirstRow && pageFraction === undefined && !extend;
    focusVerticalDestination(to, cell, toHeader);
  }

  function jumpToEdge(edge: 'first' | 'last') {
    const id = edge === 'first' ? order[0] : order.at(-1);
    if (id === undefined) {
      return;
    }

    const cell = focusedElement()?.closest<HTMLTableCellElement>('th,td');
    if (cell) {
      focusCell(rowElement(id), cell.cellIndex);
    } else {
      focusRow(id);
    }
  }

  function escape() {
    if (selected.size) {
      clearSelection();
      return true;
    }

    const focused = focusedElement();
    if (!focused) {
      return false;
    }

    const id = rowId(focused);
    if (id !== undefined && focused !== rowElement(id)) {
      focusRow(id);
    } else {
      focused.blur();
      focus.clearActive();
    }

    return true;
  }

  function reset() {
    clearSelection();
    focus.resetActive();
    const table = tableElement();
    if (table) {
      setTabStop(table);
    }
  }

  function onCopy(event: ClipboardEvent<HTMLDivElement>) {
    const target = event.target;
    if (
      suspended ||
      event.defaultPrevented ||
      !(target instanceof HTMLElement) ||
      !event.currentTarget.contains(target) ||
      target.matches('textarea,input:not([type=checkbox])') ||
      target.isContentEditable ||
      window.getSelection()?.isCollapsed === false
    ) {
      return;
    }

    const targets = keyboardTargets();
    if (!targets.length) {
      return;
    }

    const details = targets.map(row => {
      const amount = money(Number(row.amount), row.currency);
      const tags = transactionTags(row, metadata).map(tag => `[${tag.label}]`);
      const lines = [`${row.date} ${amount} ${row.payee}`, categoryName(row, metadata)];
      if (row.notes?.trim()) {
        lines.push(row.notes);
      }
      if (tags.length) {
        lines.push(`tagged as ${tags.join(' ')}`);
      }
      if (row.id > 0) {
        lines.push(`txn:${row.id}`);
      }
      return lines.join('\n');
    });

    event.clipboardData.setData('text/plain', details.join('\n\n'));
    event.preventDefault();
  }

  function onNavigationKey(event: KeyboardEvent<HTMLDivElement>, target: HTMLElement) {
    const row = target.closest<HTMLTableRowElement>('tr');
    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowUp':
        event.preventDefault();
        move(event.key === 'ArrowDown' ? 1 : -1, event.shiftKey);
        break;
      case 'PageDown':
      case 'PageUp': {
        if (active === undefined || !row) {
          return;
        }
        event.preventDefault();
        move(event.key === 'PageDown' ? 1 : -1, event.shiftKey, 1);
        break;
      }
      case 'Tab':
      case 'ArrowLeft':
      case 'ArrowRight':
        moveAlongRow(event, target);
        break;
      case 'Home':
      case 'End':
        moveToEdge(event, row, first => rowElement(first ? order[0] : order.at(-1)));
        break;
    }
  }

  function toggleSelectionFromKey(
    event: KeyboardEvent<HTMLDivElement>,
    target: HTMLElement,
  ) {
    if (active === undefined || target.closest('button,input')) {
      return;
    }

    event.preventDefault();
    toggleTransaction(active, event.shiftKey);
  }

  function onKeyDownCapture(event: KeyboardEvent<HTMLDivElement>) {
    const target = event.target;
    if (
      !hasFocus ||
      suspended ||
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      !(target instanceof HTMLElement) ||
      !event.currentTarget.contains(target) ||
      target.closest('textarea,input:not([type=checkbox]),[contenteditable=true]')
    ) {
      return;
    }

    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'a') {
      event.preventDefault();
      selection.selectAll(active);
      return;
    }

    if (event.key === ' ') {
      toggleSelectionFromKey(event, target);
      return;
    }

    onNavigationKey(event, target);
  }

  return {
    active,
    hasFocus,
    selected,
    focusedRow,
    selectedRows,
    rowElement,
    revealEditorCell: focus.revealEditorCell,
    focusWhenVisible: focus.focusWhenVisible,
    restoreRowFocus: focus.restoreRowFocus,
    focusRow,
    focusTarget,
    focusedTransaction,
    keyboardTargets,
    move,
    jumpToEdge,
    escape,
    toggleFocused: () => {
      if (active !== undefined) {
        toggleTransaction(active);
      }
    },
    extendToFocused: () => {
      if (active !== undefined) {
        selection.extend(active, active, false);
      }
    },
    endRange: selection.endRange,
    clearSelection,
    restoreSelection: selection.restoreSelection,
    reset,
    toggleRow: toggleTransaction,
    toggleAll: () => selection.toggleAll(active),
    bindings: {...focus.bindings, onCopy, onKeyDownCapture},
  };
}

export type GridInteraction = Pick<
  ReturnType<typeof useTransactionGrid>,
  'selected' | 'toggleRow' | 'toggleAll' | 'bindings'
>;
