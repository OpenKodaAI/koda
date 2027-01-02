import type { Migration } from './types';

/**
 * Every connection lists its models again at the next start, because the lists of before lack the
 * levels that Koda now reads (L04 §5.4, R5868). 0 is "long ago": null would mean that the
 * connection was never connected, and would turn models on.
 */
export const providersResync: Migration = {
  id: '20270102000900_providers_resync',
  sql: `
UPDATE provider_connections SET models_synced_at = 0 WHERE models_synced_at IS NOT NULL;
`,
};
