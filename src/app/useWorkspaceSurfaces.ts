import {useLayoutEffect, useRef, useState} from 'react';

import type {Row} from '../data/api';
import {draftChange} from '../data/editChanges';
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
  | {kind: 'edit'; field: Field; ids: number[]};

type WorkspaceSurface =
  | {
      kind: 'palette';
      overlay: Overlay;
      origin: {element: HTMLElement | null; rowId?: number};
    }
  | {kind: 'inline'; id: number; field: InlineEditorField}
  | {kind: 'cell'; id: number; field: CellEditorField; anchor: HTMLElement};

export function useWorkspaceSurfaces(data: WorkspaceData) {
  const {
    metadata,
    view: {visible, sort},
  } = data;
  const [surface, setSurface] = useState<WorkspaceSurface>();
  const commandButton = useRef<HTMLButtonElement>(null);
  const pendingFocus = useRef<() => HTMLElement | null>(undefined);
  const palette = surface?.kind === 'palette' ? surface : undefined;
  const overlay = palette?.overlay;
  const rowEditor = surface?.kind === 'palette' ? undefined : surface;
  const editorRow = rowEditor && visible.find(row => row.id === rowEditor.id);
  const suspended = Boolean(palette) || Boolean(editorRow);
  const grid = useTransactionGrid(visible, suspended, commandButton, metadata);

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
      grid.rowElement(origin?.rowId) ??
      grid.rowElement(grid.active) ??
      commandButton.current
    );
  }

  function open(next: Overlay) {
    const origin = palette?.origin ?? {
      element:
        document.activeElement instanceof HTMLElement ? document.activeElement : null,
      rowId: grid.focusedTransaction()?.id,
    };
    setSurface({kind: 'palette', overlay: next, origin});
  }

  function close() {
    pendingFocus.current = restoreFocus;
    setSurface(current => (current === palette ? undefined : current));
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
    restoreFocus,
    open,
    close,
  };
}

export function workspaceEditors(data: WorkspaceData, surfaces: WorkspaceSurfaces) {
  const {edits, view} = data;
  const {overlay, palette, grid, rowEditor, editorRow, setSurface, open, close} =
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

  function showEditor(field: Field, rows: Row[]) {
    if (!rows.length) {
      return;
    }

    if (rows.length === 1 && !palette) {
      const [{id}] = rows;
      const anchor = grid.revealEditorCell(id, field);
      if (anchor) {
        setSurface(
          isCellEditorField(field)
            ? {kind: 'cell', id, field, anchor}
            : {kind: 'inline', id, field},
        );
        return;
      }
    }

    open({kind: 'edit', field, ids: rows.map(row => row.id)});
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

  return {clearFilters, changeRows, showEditor, closeRowEditor, saveRowEditor, review};
}

export type WorkspaceSurfaces = ReturnType<typeof useWorkspaceSurfaces>;
export type WorkspaceEditors = ReturnType<typeof workspaceEditors>;
