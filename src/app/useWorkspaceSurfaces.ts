import {useLayoutEffect, useRef, useState} from 'react';

import {canEditRow, transactionRef, type Row, type TransactionRef} from '../data/api';
import {draftChange} from '../data/editChanges';
import type {GroupEdit} from '../data/groupMembership';
import type {RowPatch} from '../editors/TransactionEditor';
import {selectionKey} from '../transactions/selection';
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

function workspaceRowEditors(surface: WorkspaceSurface | undefined, rows: Row[]) {
  if (!surface || surface.kind === 'palette') {
    return {};
  }

  const editorRow = rows.find(row => transactionRef(row) === surface.id);
  return {
    rowEditor: surface,
    editorRow,
    inlineEditor: editorRow && surface.kind === 'inline' ? surface : undefined,
    cellEditor: editorRow && surface.kind === 'cell' ? surface : undefined,
  };
}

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
  const {rowEditor, editorRow, inlineEditor, cellEditor} = workspaceRowEditors(
    surface,
    visible,
  );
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
    inlineEditor,
    cellEditor,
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
  const {
    overlay,
    palette,
    grid,
    cellEditor,
    inlineEditor,
    editorRow,
    setSurface,
    dismiss,
    open,
    close,
  } = surfaces;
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

  function closeCellEditor(restoreRowFocus: boolean) {
    if (!cellEditor) {
      return;
    }

    setSurface(current => (current === cellEditor ? undefined : current));
    if (restoreRowFocus) {
      grid.restoreRowFocus(cellEditor.id);
    }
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

  function finishInline(value?: string, restore = true) {
    if (!inlineEditor) {
      return;
    }
    const {id, field} = inlineEditor;
    setSurface(current => (current === inlineEditor ? undefined : current));
    const row = editorRow;
    if (value !== undefined && row) {
      if (field === 'payee') {
        changeRows('Changed payee', [row], {payee: value});
      } else {
        changeRows('Changed note', [row], {notes: value});
      }
    }
    if (restore) {
      grid.restoreRowFocus(id);
    }
  }

  function saveGroup(edit: GroupEdit) {
    const {group} = edit;
    const grouping = group.kind === 'group';
    if (overlay) {
      dismiss(!grouping);
    }

    if (grouping && group.output) {
      grid.focusGroup(group.output.ref);
    }
    edits.save({
      ...edit,
      selection: grouping ? grid.selectedRows.map(selectionKey) : undefined,
    });
  }

  function undo() {
    const edit = edits.replay('undo');
    if (edit && 'group' in edit && edit.selection) {
      grid.restoreSelection(edit.selection);
    }
  }

  return {
    clearFilters,
    changeRows,
    saveGroup,
    undo,
    showEditor,
    closeCellEditor,
    review,
    finishInline,
  };
}

export type WorkspaceSurfaces = ReturnType<typeof useWorkspaceSurfaces>;
export type WorkspaceEditors = ReturnType<typeof workspaceEditors>;
