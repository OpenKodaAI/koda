import type { ComponentType } from 'react';
import type { NavigateFunction, RouteObject } from 'react-router';
import type { LocaleBundle } from '@/shared/i18n';
export { lazyPage, lazyPart, preloadParts } from './lazy-part';

/** An action offered by quick search (⌘K). */
export interface Command {
  id: string;
  /** i18n key inside the feature's namespace. */
  titleKey: string;
  group: 'navigation' | 'create' | 'appearance' | 'actions';
  icon: ComponentType<{ className?: string }>;
  keywords?: string[];
  /** Mac-notation keys, e.g. ['mod', 'K']. */
  shortcut?: string[];
  run: (context: { navigate: NavigateFunction }) => void;
}

/**
 * What a feature contributes to the app. Each feature has one in its manifest.ts and
 * exports it from its index.ts; src/app/registry.ts lists them. Nothing else wires a feature in.
 */
export interface FeatureManifest {
  /** Also the i18n namespace. */
  id: string;
  /** Pages rendered inside the app shell. */
  routes?: RouteObject[];
  /** Pages rendered without the shell (e.g. onboarding). */
  fullscreenRoutes?: RouteObject[];
  locales: LocaleBundle;
  commands?: Command[];
}
