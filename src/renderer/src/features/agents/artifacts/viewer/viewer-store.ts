import { create } from 'zustand';
import type { Artifact, MascotSpec } from '@/domain';
import type { ArtifactActions } from '../artifact-actions';

export interface OpenArtifactOptions extends Omit<ArtifactActions, 'onOpen'> {
  /** Mascot of the producing agent (loading and error states). */
  mascot?: MascotSpec;
  agentName?: string;
}

interface ViewerState {
  artifacts: Artifact[];
  openId: string | null;
  options: OpenArtifactOptions;
  setOpenId: (id: string | null) => void;
}

/** State behind `<ArtifactViewerHost />`, for surfaces that do not own a viewer (chat). */
export const useArtifactViewer = create<ViewerState>((set) => ({
  artifacts: [],
  openId: null,
  options: {},
  setOpenId: (openId) => set({ openId }),
}));

/**
 * Opens the artifact viewer from anywhere. `artifacts` is the list prev/next browses (pass just
 * `[artifact]` for a single file). Requires `<ArtifactViewerHost />` to be mounted once.
 */
export function openArtifact(
  artifact: Artifact,
  artifacts: Artifact[] = [artifact],
  options: OpenArtifactOptions = {},
): void {
  const list = artifacts.some((item) => item.id === artifact.id)
    ? artifacts
    : [artifact, ...artifacts];
  useArtifactViewer.setState({ artifacts: list, openId: artifact.id, options });
}

export function openArtifactById(openId: string) {
  useArtifactViewer.setState({ openId, artifacts: [], options: {} });
}
export function closeArtifactViewer(): void {
  useArtifactViewer.setState({ openId: null });
}
