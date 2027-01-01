import type { FeatureManifest } from '@/shared/feature';
import en from './i18n/en.json';

/** Updates and safe mode (L29 §9, L01 §5.3, §5.5): what the shell and About show of them. */
export const updatesFeature: FeatureManifest = {
  id: 'updates',
  locales: { en },
};
