import { lazyPart } from '@/shared/feature';

export const ArtifactViewerHost = lazyPart(
  () => import('./artifacts/viewer/ArtifactViewerHost'),
  'ArtifactViewerHost',
);
export const AgentImportReview = lazyPart(
  () => import('./imports/AgentImportReview'),
  'AgentImportReview',
);
