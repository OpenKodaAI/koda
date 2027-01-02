import { summarizeAccounts } from '@koda/contracts/integration-summary';
import {
  IntegrationViewSchema,
  type IntegrationAccountView,
  type IntegrationView,
} from '@koda/contracts/entities/integrations';
import { KodaError } from '../../kernel';
import bundled from '../../../../resources/catalogue/integrations.json';
import type { IntegrationCataloguePort } from '../ports';
import { regionChoices } from '@koda/contracts/integration-fields';
import { withClients } from './clients';
import { validateCatalogue } from './validate';
import { methodsFor } from './methods';
import type { IntegrationCatalogueDeps } from './ports';

export type * from './ports';
export function createIntegrationCatalogue(
  deps: IntegrationCatalogueDeps = {},
): IntegrationCataloguePort {
  const entries = withClients(
    validateCatalogue(deps.source === undefined ? bundled : deps.source),
    deps.clients ?? {},
  );
  const rows = new Map(entries.map((row) => [row.id, row]));
  function get(id: string) {
    const row = rows.get(id);
    if (!row) throw new KodaError('integrations.not_found');
    return structuredClone(row);
  }
  return {
    delivery: deps.delivery ?? 'm5',
    ...(deps.ready ? { ready: deps.ready } : {}),
    entries: () => structuredClone(entries),
    get,
    methods: (id, mode, caller) => methodsFor(get(id), deps, mode, caller),
  };
}

export function integrationViews(
  catalogue: IntegrationCataloguePort,
  accounts: ReadonlyMap<string, readonly IntegrationAccountView[]>,
  delivery: IntegrationCatalogueDeps['delivery'] = catalogue.delivery ?? 'm5',
  enabled?: (integration: string, scope: string) => boolean | undefined,
): IntegrationView[] {
  const result = IntegrationViewSchema.array().safeParse(
    catalogue.entries().map((row) => ({
      id: row.id,
      name: row.name,
      brand: row.brand,
      category: row.category,
      description: row.description,
      kind: row.kind,
      recommended: row.recommended,
      multiAccount: row.multiAccount,
      available: row.delivery <= delivery || catalogue.ready?.has(row.id) === true,
      delivery: row.delivery === 'm5' ? 'M5' : row.delivery === 'm6' ? 'M6' : 'M7',
      verification: row.verification ?? 'unverified',
      regions: regionChoices(row),
      scopes: row.scopes.map(({ id, label, description, risky, defaultEnabled }) => ({
        id,
        label,
        description,
        risky,
        granted: enabled?.(row.id, id) ?? defaultEnabled,
      })),
      ...summarizeAccounts(accounts.get(row.id) ?? []),
    })),
  );
  if (!result.success) throw new KodaError('core.invalid_config');
  return result.data;
}
export { readClients } from './clients';
export { suppliedSecret } from '@koda/contracts/integration-clients';
export { READY_CONNECTORS } from './ready';
export { reviewRegistration } from './registration';
