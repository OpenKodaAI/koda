/** The model catalogue, profiles, price rules and effort (L04 §2.4–§2.6, §5.3, §5.6; M2 package A). */
export { createCatalogue, type CatalogueDeps, type CatalogueModule } from './service';
export type { CatalogueApi, ProfileResult } from './facade';
export { modelView, capabilitiesOf, type ModelViewInput } from './views';
export { resolveEffort, providerOptionsOf } from './effort';
export { statedEffort } from './stated';
export { tierByPrice } from './merge';
export { createPriceRuleStore, type PriceRuleStore } from './price-rules';
export type { BundledPlan } from './plans';
export { createResources, noCatalogueFetch, noModelDirectory, resourceDirs } from './defaults';
export type * from './ports';
