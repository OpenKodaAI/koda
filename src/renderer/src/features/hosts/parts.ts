import { lazyPart } from '@/shared/feature';

export const HostQuestions = lazyPart(() => import('./components/HostQuestions'), 'HostQuestions');
