import { useArtifactActions } from '../use-artifact-actions';
import { useDeleteArtifacts } from '../use-delete-artifacts';
import { ArtifactViewer } from './ArtifactViewer';
import { useArtifactViewer } from './viewer-store';

/** Mount once (app shell or a feature root) to let `openArtifact()` show the viewer. */
export function ArtifactViewerHost() {
  const artifacts = useArtifactViewer((state) => state.artifacts);
  const openId = useArtifactViewer((state) => state.openId);
  const options = useArtifactViewer((state) => state.options);
  const setOpenId = useArtifactViewer((state) => state.setOpenId);
  const actions = useArtifactActions();
  const remove = useDeleteArtifacts(() => setOpenId(null));
  return (
    <>
      <ArtifactViewer
        artifacts={artifacts}
        openId={openId}
        onOpenIdChange={setOpenId}
        {...actions}
        onDelete={remove.request}
        {...options}
      />
      {remove.dialog}
    </>
  );
}
