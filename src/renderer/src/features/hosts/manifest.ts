import type { FeatureManifest } from '@/shared/feature';
import en from './i18n/en.json';

/** Hosts over SSH (L24b §9): their part of Settings and what other screens say of a host. */
export const hostsFeature: FeatureManifest = {
  id: 'hosts',
  locales: { en },
};
