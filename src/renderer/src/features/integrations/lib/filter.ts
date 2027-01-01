import type { IntegrationCategory, McpServer } from '@/domain';
import type { CatalogueItem as Integration } from '@/services/integrations';

/** Section order of what can be added. */
export const categories: IntegrationCategory[] = [
  'code',
  'communication',
  'productivity',
  'project',
  'data',
  'design',
  'mcp',
];

/** Connected or needing attention: anything the user has set up. */
export function isSetUp(integration: Integration): boolean {
  return integration.status !== 'available';
}

export function matchesQuery(integration: Integration, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return (
    integration.name.toLowerCase().includes(q) ||
    integration.brand.toLowerCase().includes(q) ||
    integration.description.toLowerCase().includes(q) ||
    integration.category.includes(q) ||
    integration.accounts.some((account) =>
      `${account.name} ${account.handle}`.toLowerCase().includes(q),
    )
  );
}

export function serverMatches(server: McpServer, query: string): boolean {
  const q = query.trim().toLowerCase();
  return !q || `${server.name} ${server.endpoint}`.toLowerCase().includes(q);
}

export type CatalogItem =
  { kind: 'integration'; integration: Integration } | { kind: 'server'; server: McpServer };

export interface CatalogSection {
  id: 'results' | 'connected' | 'recommended' | IntegrationCategory;
  items: CatalogItem[];
}

const byName = (a: Integration, b: Integration) => a.name.localeCompare(b.name);
const asIntegration = (integration: Integration): CatalogItem => ({
  kind: 'integration',
  integration,
});
const asServer = (server: McpServer): CatalogItem => ({ kind: 'server', server });

/**
 * What is connected first, with the servers, then what can be added: recommended, then by kind.
 * A search spans everything in one list.
 */
export function catalogSections(
  integrations: Integration[],
  servers: McpServer[],
  query = '',
): CatalogSection[] {
  const sorted = [...integrations].sort(byName);
  const recommended = sorted.filter((item) => item.recommended && !isSetUp(item));
  const rest = sorted.filter((item) => !isSetUp(item) && !item.recommended);
  const list: CatalogSection[] = query.trim()
    ? [
        {
          id: 'results',
          items: [
            ...sorted.filter((item) => matchesQuery(item, query)).map(asIntegration),
            ...servers.filter((server) => serverMatches(server, query)).map(asServer),
          ],
        },
      ]
    : [
        {
          id: 'connected',
          items: [...sorted.filter(isSetUp).map(asIntegration), ...servers.map(asServer)],
        },
        { id: 'recommended', items: recommended.map(asIntegration) },
        ...categories.map((category) => ({
          id: category,
          items: rest.filter((item) => item.category === category).map(asIntegration),
        })),
      ];
  return list.filter(({ items }) => items.length > 0);
}
