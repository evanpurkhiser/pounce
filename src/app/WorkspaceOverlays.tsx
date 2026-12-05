import {Modal} from '../ui/Palette';

import type {WorkspaceSurfaces} from './useWorkspaceSurfaces';
import type {WorkspaceModal} from './workspacePalette';

export function WorkspaceOverlays({
  surfaces,
  modal,
}: {
  surfaces: WorkspaceSurfaces;
  modal: WorkspaceModal;
}) {
  const {overlay, close, restoreFocus} = surfaces;
  if (!modal || !overlay) {
    return;
  }

  return (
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
  );
}
