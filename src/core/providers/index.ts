/**
 * Providers (L04, M2 package B): connections, credentials, the connection test, model sync, local
 * discovery and pulls, OpenRouter usage windows, credential selection and the import sanitizer.
 * Keys never pass through here: the Secure Form is claimed into the vault and provider-net
 * resolves the reference at send time (breakdown §4.1 rule 1).
 */
export { createProviders, type Providers, type ProvidersDeps } from './create-providers';
export type { ProvidersModuleFacade } from './facade';
export { settingsOverRepo } from './defaults';
export { providerNetOf, sourceOf as sourceOfKind, type NetPeer } from './net-adapter';
export { PULL_JOB } from './pull';
export type * from './ports';
export { providersImportSanitizer } from './import-sanitizer';
