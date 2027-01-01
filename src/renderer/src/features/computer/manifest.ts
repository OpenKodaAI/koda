import type { FeatureManifest } from '@/shared/feature';
import en from './i18n/en.json';

/** Computer use (L23 §9): what other screens show of a session. It has no page of its own. */
export const computerFeature: FeatureManifest = {
  id: 'computer',
  locales: { en },
};
