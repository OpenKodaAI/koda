import { notImplemented, type Implementer } from './shared';
import type { ProvidersHandler } from './providers';

/**
 * Package A (L04 §2.4–§2.6, §5.3, §5.6, M2): the catalogue, merged profiles, price overrides and
 * effort resolution, served by `core/catalogue`. Merged under `providers` in `router.ts`. A facade
 * that is `undefined` keeps the stubs.
 */
export interface CatalogueFacade {
  catalogue: ProvidersHandler<'catalogue'>;
  profile: ProvidersHandler<'profile'>;
  resolveEffort: ProvidersHandler<'resolveEffort'>;
  setModelOverride: ProvidersHandler<'setModelOverride'>;
  setPriceOverride: ProvidersHandler<'setPriceOverride'>;
  refreshCatalogue: ProvidersHandler<'refreshCatalogue'>;
}

export function catalogueRoutes(os: Implementer, facade: CatalogueFacade | undefined) {
  const p = os.providers;
  if (!facade) {
    return {
      catalogue: p.catalogue.handler(notImplemented('providers.catalogue')),
      profile: p.profile.handler(notImplemented('providers.profile')),
      resolveEffort: p.resolveEffort.handler(notImplemented('providers.resolveEffort')),
      setModelOverride: p.setModelOverride.handler(notImplemented('providers.setModelOverride')),
      setPriceOverride: p.setPriceOverride.handler(notImplemented('providers.setPriceOverride')),
      refreshCatalogue: p.refreshCatalogue.handler(notImplemented('providers.refreshCatalogue')),
    };
  }
  const f = facade;
  return {
    catalogue: p.catalogue.handler(({ input, context }) => f.catalogue(input, context)),
    profile: p.profile.handler(({ input, context }) => f.profile(input, context)),
    resolveEffort: p.resolveEffort.handler(({ input, context }) => f.resolveEffort(input, context)),
    setModelOverride: p.setModelOverride.handler(({ input, context }) =>
      f.setModelOverride(input, context),
    ),
    setPriceOverride: p.setPriceOverride.handler(({ input, context }) =>
      f.setPriceOverride(input, context),
    ),
    refreshCatalogue: p.refreshCatalogue.handler(({ input, context }) =>
      f.refreshCatalogue(input, context),
    ),
  };
}
