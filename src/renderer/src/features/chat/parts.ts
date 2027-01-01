import { lazyPart } from '@/shared/feature';

export const NewChannelForm = lazyPart(
  () => import('./components/NewChannelForm'),
  'NewChannelForm',
);
export const NewSessionForm = lazyPart(
  () => import('./components/NewSessionForm'),
  'NewSessionForm',
);
