import type { FeatureManifest } from '@/shared/feature';
import en from './i18n/en.json';

/** Dictation and reading aloud (L14 §5.5), for the message box and the settings. It has no page. */
export const voiceFeature: FeatureManifest = {
  id: 'voice',
  locales: { en },
};
