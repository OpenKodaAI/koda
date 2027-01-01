import { useState } from 'react';
import { ON_MOCK_CORE } from '@/services';
import { openArtifact } from '@/features/agents';
import type { Artifact, MessageAttachment } from '@/domain';
import { attachmentArtifact } from './attachment-artifact';

export interface SharedFileRef {
  /** Unique within the conversation (becomes the artifact id). */
  id: string;
  attachment: MessageAttachment;
  at: string;
}

/**
 * Opens shared files in the artifact viewer, browsing the given list with prev/next. The returned
 * function gives undefined for a file the viewer cannot show.
 */
export function useOpenFile(files: SharedFileRef[]) {
  const [picked, setPicked] = useState<string>();
  const toArtifact = (file: SharedFileRef) =>
    ON_MOCK_CORE && !file.attachment.blobId
      ? attachmentArtifact(file.attachment, file.at, file.id)
      : undefined;
  const openFile = (file: SharedFileRef): (() => void) | undefined => {
    if (file.attachment.blobId) return () => setPicked(file.id);
    const artifact = toArtifact(file);
    if (!artifact) return undefined;
    return () => {
      const all = files.map(toArtifact).filter((item): item is Artifact => Boolean(item));
      openArtifact(artifact, all);
    };
  };
  return {
    openFile,
    preview: files.find((f) => f.id === picked)?.attachment,
    closePreview: () => setPicked(undefined),
  };
}
