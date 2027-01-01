import type { IntegrationCategory, McpServer } from '@/domain';
import type { CatalogueItem as Integration } from '@/services/integrations';

/** A catalog category (MCP servers have their own pill). */
export type Category = Exclude<IntegrationCategory, 'mcp'>;
/** The selected pill. `connected` is reached from the "N connected" summary. */
export type CatalogFilter = 'all' | 'connected' | 'mcp' | Category;

/** Section order on "All". */
export const categories: Category[] = [
  'code',
  'communication',
  'productivity',
  'project',
  'data',
  'design',
];
/** Pills shown in the row; the rest sit under "More". */
export const pillFilters: CatalogFilter[] = [
  'all',
  'code',
  'communication',
  'productivity',
  'project',
  'mcp',
];
export const moreFilters: CatalogFilter[] = ['data', 'design'];

/** Rows a section shows on "All" before its "View all". */
export const PREVIEW_ROWS = 4;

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

export type SectionKind = 'results' | 'recommended' | 'connected' | 'local' | 'remote' | 'category';

export interface CatalogSection {
  id: string;
  kind: SectionKind;
  category?: Category;
  /** Rows to show. */
  items: CatalogItem[];
  /** Rows in the full section, before trimming to a preview. */
  total: number;
  /** Pill that shows the whole section, when the preview is trimmed. */
  viewAll?: CatalogFilter;
}

const byName = (a: Integration, b: Integration) => a.name.localeCompare(b.name);
const asIntegration = (integration: Integration): CatalogItem => ({
  kind: 'integration',
  integration,
});
const asServer = (server: McpServer): CatalogItem => ({ kind: 'server', server });

function section(
  id: string,
  kind: SectionKind,
  items: CatalogItem[],
  preview: number | null,
  viewAll?: CatalogFilter,
  category?: Category,
): CatalogSection | null {
  if (items.length === 0) return null;
  const trimmed = preview !== null && items.length > preview;
  return {
    id,
    kind,
    category,
    items: trimmed ? items.slice(0, preview) : items,
    total: items.length,
    viewAll: trimmed ? viewAll : undefined,
  };
}

/**
 * What the catalog shows for a pill and a search. A search spans everything and ignores the pill;
 * "All" previews each group with a "View all"; any other pill shows its group in full.
 */
export function catalogSections(
  integrations: Integration[],
  servers: McpServer[],
  filter: CatalogFilter,
  query = '',
): CatalogSection[] {
  const sorted = [...integrations].sort(byName);
  const mcpApps = (items: Integration[], local: boolean) =>
    items
      .filter((row) => row.category === 'mcp' && (row.kind === 'local-mcp') === local)
      .map(asIntegration);
  const local = servers.filter((server) => server.transport === 'stdio');
  const remote = servers.filter((server) => server.transport === 'http');
  let list: (CatalogSection | null)[];

  if (query.trim()) {
    list = [
      section(
        'results',
        'results',
        [
          ...sorted.filter((item) => matchesQuery(item, query)).map(asIntegration),
          ...servers.filter((server) => serverMatches(server, query)).map(asServer),
        ],
        null,
      ),
    ];
  } else if (filter === 'all') {
    const recommended = sorted.filter((item) => item.recommended && !isSetUp(item));
    // An app shown under "Recommended" is not repeated in its category preview.
    const rest = sorted.filter((item) => !recommended.includes(item));
    list = [
      section('recommended', 'recommended', recommended.map(asIntegration), null),
      section(
        'local',
        'local',
        [...local.map(asServer), ...mcpApps(rest, true)],
        PREVIEW_ROWS,
        'mcp',
      ),
      ...categories.map((category) =>
        section(
          category,
          'category',
          rest.filter((item) => item.category === category).map(asIntegration),
          PREVIEW_ROWS,
          category,
          category,
        ),
      ),
      section(
        'remote',
        'remote',
        [...remote.map(asServer), ...mcpApps(rest, false)],
        PREVIEW_ROWS,
        'mcp',
      ),
    ];
  } else if (filter === 'connected') {
    list = [section('connected', 'connected', sorted.filter(isSetUp).map(asIntegration), null)];
  } else if (filter === 'mcp') {
    list = [
      section('local', 'local', [...local.map(asServer), ...mcpApps(sorted, true)], null),
      section('remote', 'remote', [...remote.map(asServer), ...mcpApps(sorted, false)], null),
    ];
  } else {
    list = [
      section(
        filter,
        'category',
        sorted.filter((item) => item.category === filter).map(asIntegration),
        null,
        undefined,
        filter,
      ),
    ];
  }
  return list.filter((item): item is CatalogSection => item !== null);
}
