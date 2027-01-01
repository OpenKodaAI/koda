import { portuguese } from '@/app/portuguese';
import type { FeatureManifest } from '@/shared/feature';
import type { LocaleBundle } from '@/shared/i18n';

/**
 * For tests: the words of a feature in both languages at once. The app loads Portuguese as a file of
 * its own, and a feature names only its English words (R5509).
 */
export const allWords = (feature: FeatureManifest): LocaleBundle => ({
  ...feature.locales,
  'pt-BR': portuguese[feature.id] ?? {},
});
