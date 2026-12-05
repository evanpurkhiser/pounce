import {useLayoutEffect, useRef, useState} from 'react';

import {canEditRow, transactionRef, type Row, type TransactionRef} from '../data/api';
import {draftChange} from '../data/editChanges';
import type {GroupEdit} from '../data/groupMembership';
import type {RowPatch} from '../editors/TransactionEditor';
import {
  isCellEditorField,
  reviewTargets,
  type CellEditorField,
  type Field,
  type InlineEditorField,
  type ReviewStatus,
} from '../transactions/transactionActions';
import type {MultiValueFacet} from '../transactions/transactionView';
import {useTransactionGrid} from '../transactions/useTransactionGrid';

import type {WorkspaceData} from './useWorkspaceData';

export type Overlay =
  | {
      kind:
        | 'commands'
        | 'sort'
        | 'filters'
        | 'month'
        | 'search'
        | 'range'
        | 'shortcuts'
        | 'connect';
    }
  | {kind: 'facet'; facet: MultiValueFacet}
  | {kind: 'edit'; field: Field; ids: TransactionRef[]};

type WorkspaceSurface =
  | {
      kind: 'palette';
      overlay: Overlay;
      origin: {element: HTMLElement | null; target?: TransactionRef};
    }
  | {kind: 'inline'; id: TransactionRef; field: InlineEditorField}
  | {kind: 'cell'; id: TransactionRef; field: CellEditorField; anchor: HTMLElement};

export function useWorkspaceSurfaces(data: WorkspaceData) {
  const {
    metadata,
    edits,
    view: {visible, sort},
  } = data;
  const [surface, setSurface] = useState<WorkspaceSurface>();
  const restorePaletteOrigin = useRef(true);
  const commandButton = useRef<HTMLButtonElement>(null);
  const pendingFocus = useRef<() => HTMLElement | null>(undefined);
  const palette = surface?.kind === 'palette' ? surface : undefined;
  const overlay = palette?.overlay;
  const rowEditor = surface?.kind === 'palette' ? undefined : surface;
  const editorRow =
    rowEditor && visible.find(row => transactionRef(row) === rowEditor.id);
  const suspended = Boolean(palette) || Boolean(editorRow);
  const grid = useTransactionGrid(
    visible,
    suspended,
    commandButton,
    metadata,
    edits.restoringSelection,
    edits.busy,
  );

  useLayoutEffect(() => {
    grid.endRange();
  }, [sort?.column, sort?.direction]);

  useLayoutEffect(() => {
    if (rowEditor && !editorRow) {
      setSurface(current => (current === rowEditor ? undefined : current));
    }
  }, [rowEditor, editorRow]);

  useLayoutEffect(() => {
    if (suspended || !pendingFocus.current) {
      return;
    }
    const restore = pendingFocus.current;
    pendingFocus.current = undefined;
    grid.focusTarget(restore());
  }, [suspended]);
  function restoreFocus() {
    const origin = palette?.origin;
    if (origin?.element?.isConnected) {
      return origin.element;
    }

    return (
      grid.rowElement(visible.find(row => transactionRef(row) === origin?.target)?.id) ??
      grid.rowElement(grid.active) ??
      commandButton.current
    );
  }

  function open(next: Overlay) {
    restorePaletteOrigin.current = true;
    const focused = grid.focusedTransaction();
    const origin = palette?.origin ?? {
      element:
        document.activeElement instanceof HTMLElement ? document.activeElement : null,
      target: focused && transactionRef(focused),
    };
    setSurface({kind: 'palette', overlay: next, origin});
  }

  function dismiss(restore: boolean) {
    restorePaletteOrigin.current = restore;
    pendingFocus.current = restore ? restoreFocus : undefined;
    setSurface(current => (current === palette ? undefined : current));
  }

  function close() {
    dismiss(true);
  }

  return {
    palette,
    overlay,
    editorRow,
    rowEditor,
    suspended,
    grid,
    commandButton,
    setSurface,
    restoreFocus: () =>
      restorePaletteOrigin.current ? restoreFocus() : (false as const),
    dismiss,
    open,
    close,
  };
}

export function workspaceEditors(data: WorkspaceData, surfaces: WorkspaceSurfaces) {
  const {edits, view} = data;
  const {overlay, palette, grid, rowEditor, editorRow, setSurface, dismiss, open, close} =
    surfaces;
  function clearFilters() {
    view.clearFilters();
    if (overlay) {
      close();
    }
  }

  function changeRows(label: string, rows: Row[], patch: RowPatch) {
    if (overlay) {
      close();
    }
    edits.save({
      kind: 'fields',
      label,
      changes: rows.flatMap(row => {
        const change = draftChange(row, typeof patch === 'function' ? patch(row) : patch);
        return change ? [change] : [];
      }),
    });
  }

  function showEditor(field: Field, candidates: Row[]) {
    const rows = candidates.filter(canEditRow);
    if (!rows.length) {
      return;
    }

    if (rows.length === 1 && !palette) {
      const [row] = rows;
      const {id} = row;
      const target = transactionRef(row);
      const anchor = grid.revealEditorCell(id, field);
      if (anchor) {
        setSurface(
          isCellEditorField(field)
            ? {kind: 'cell', id: target, field, anchor}
            : {kind: 'inline', id: target, field},
        );
        return;
      }
    }

    open({kind: 'edit', field, ids: rows.map(transactionRef)});
  }

  function closeRowEditor(restoreFocus = true) {
    if (!rowEditor) {
      return;
    }

    setSurface(current => (current === rowEditor ? undefined : current));
    if (restoreFocus) {
      grid.restoreRowFocus(rowEditor.id);
    }
  }

  function saveRowEditor(label: string, patch: RowPatch, restoreFocus = true) {
    if (!editorRow) {
      return;
    }

    closeRowEditor(restoreFocus);
    changeRows(label, [editorRow], patch);
  }

  function review(status: ReviewStatus, rows: Row[]) {
    const candidates = reviewTargets(rows, status);
    if (!candidates.length) {
      return;
    }

    changeRows(
      status === 'reviewed' ? 'Marked reviewed' : 'Marked unreviewed',
      candidates,
      {status},
    );
  }

  function saveGroup(edit: GroupEdit) {
    const {group} = edit;
    const grouping = group.kind === 'group';
    if (overlay) {
      dismiss(!grouping);
    }

    if (grouping && group.output) {
      grid.focusWhenVisible(group.output.ref);
    }
    edits.save({
      ...edit,
      selection: grouping
        ? grid.selectedRows.map(row => String(transactionRef(row)))
        : undefined,
    });
  }

  function undo() {
    const edit = edits.replay('undo');
    if (edit && 'selection' in edit && edit.selection) {
      grid.restoreSelection(edit.selection);
    }
  }

  return {
    clearFilters,
    changeRows,
    saveGroup,
    undo,
    showEditor,
    closeRowEditor,
    saveRowEditor,
    review,
  };
}

export type WorkspaceSurfaces = ReturnType<typeof useWorkspaceSurfaces>;
export type WorkspaceEditors = ReturnType<typeof workspaceEditors>;
