import type { Artifact } from '@/domain';

/** What a surface can do with an artifact. Missing handlers hide their action. */
export interface ArtifactActions {
  onOpen?: (artifact: Artifact) => void;
  onDownload?: (artifact: Artifact) => void;
  onReveal?: (artifact: Artifact) => void;
  onRename?: (artifact: Artifact, title: string) => void;
  onDelete?: (artifacts: Artifact[]) => void;
}

/** A host keeps its own files: here a person reads one or saves a copy (L14 §5.6). */
export const actionsFor = <T extends ArtifactActions>(artifact: Artifact, actions: T): T =>
  artifact.hostId
    ? { ...actions, onReveal: undefined, onRename: undefined, onDelete: undefined }
    : actions;
