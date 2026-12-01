import {Popover} from '@base-ui/react/popover';

import {TransactionEditor} from '../editors/TransactionEditor';
import {
  cellEditorTriggerId,
  editTitle,
  isCellEditorField,
} from '../transactions/transactionActions';
import {Modal} from '../ui/Palette';
import paletteStyles from '../ui/Palette.module.css';

import type {WorkspaceData} from './useWorkspaceData';
import type {WorkspaceEditors, WorkspaceSurfaces} from './useWorkspaceSurfaces';
import type {WorkspaceModal} from './workspacePalette';

export function WorkspaceOverlays({
  data,
  surfaces,
  editors,
  modal,
}: {
  data: WorkspaceData;
  surfaces: WorkspaceSurfaces;
  editors: WorkspaceEditors;
  modal: WorkspaceModal;
}) {
  const {
    metadata,
    payees,
    view: {visible},
  } = data;
  const {overlay, cellEditor, editorRow, cellEditorHandle, close, restoreFocus} =
    surfaces;
  const {changeRows, closeCellEditor, showEditor} = editors;

  return (
    <>
      <Popover.Root
        handle={cellEditorHandle}
        open={Boolean(cellEditor)}
        triggerId={
          cellEditor ? cellEditorTriggerId(cellEditor.field, cellEditor.id) : null
        }
        onOpenChange={(open, {trigger, reason}) => {
          if (!open) {
            closeCellEditor(reason === 'escape-key');
            return;
          }

          const cell = trigger?.closest<HTMLElement>('[data-editor-cell]');
          const field = cell?.dataset.editorCell;
          const id = cell?.closest<HTMLElement>('[data-row-id]')?.dataset.rowId;
          const row = visible.find(row => row.id === Number(id));
          if (row && isCellEditorField(field)) {
            showEditor(field, [row]);
          }
        }}
      >
        {cellEditor && editorRow && (
          <Popover.Portal>
            <Popover.Positioner
              anchor={cellEditor.anchor}
              align="start"
              sideOffset={4}
              className={paletteStyles.cellEditorPositioner}
            >
              <Popover.Popup
                className={paletteStyles.cellEditorPopup}
                aria-label={editTitle(cellEditor.field, false)}
                initialFocus={false}
                finalFocus={false}
              >
                <TransactionEditor
                  key={cellEditor.field + cellEditor.id}
                  field={cellEditor.field}
                  rows={[editorRow]}
                  metadata={metadata}
                  payees={payees}
                  close={() => closeCellEditor(true)}
                  save={(label, patch) => {
                    closeCellEditor(true);
                    changeRows(label, [editorRow], patch);
                  }}
                />
              </Popover.Popup>
            </Popover.Positioner>
          </Popover.Portal>
        )}
      </Popover.Root>
      {modal && overlay && (
        <Modal title={modal.title} close={close} restore={restoreFocus} back={modal.back}>
          <div
            key={
              overlay.kind === 'facet'
                ? `facet:${overlay.facet}`
                : overlay.kind === 'edit'
                  ? `edit:${overlay.field}`
                  : overlay.kind
            }
          >
            {modal.body}
          </div>
        </Modal>
      )}
    </>
  );
}
