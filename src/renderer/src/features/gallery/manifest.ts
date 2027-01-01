import type { FeatureManifest } from '@/shared/feature';
import en from './i18n/en.json';
import { routes } from './routes';

export const galleryFeature: FeatureManifest = {
  id: 'gallery',
  routes: routes,
  locales: { en },
};
