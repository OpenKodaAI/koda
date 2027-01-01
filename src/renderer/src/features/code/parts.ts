import { lazyPart } from '@/shared/feature';

export const AddProjectDialog = lazyPart(
  () => import('./projects/AddProjectDialog'),
  'AddProjectDialog',
);
