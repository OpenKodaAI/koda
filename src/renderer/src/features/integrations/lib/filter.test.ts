import type { McpServer } from '@/domain';
import type { CatalogueItem as Integration } from '@/services/integrations';
import { catalogSections, matchesQuery, PREVIEW_ROWS, type CatalogSection } from './filter';

const make = (
  id: string,
  category: Integration['category'],
  extra: Partial<Integration> = {},
): Integration => ({
  id,
  name: id[0]!.toUpperCase() + id.slice(1),
  brand: id,
  category,
  description: id,
  status: 'available',
  kind: 'native',
  multiAccount: true,
  verification: 'verified',
  delivery: 'M5',
  available: true,
  accounts: [],
  scopes: [],
  agentIds: [],
  ...extra,
});

const server = (id: string, transport: McpServer['transport']): McpServer => ({
  id,
  name: id,
  transport,
  endpoint: transport === 'stdio' ? `npx ${id}` : `https://${id}.dev`,
  status: 'running',
  toolCount: 1,
});

const list = [
  make('github', 'code', { status: 'connected' }),
  make('gitlab', 'code'),
  make('sentry', 'code', { recommended: true }),
  make('vercel', 'code', { recommended: true }),
  make('postgres', 'code'),
  make('slack', 'communication', { status: 'connected', recommended: true }),
  make('gmail', 'communication', { status: 'needs-attention' }),
  make('figma', 'design'),
];
const servers = [server('fs', 'stdio'), server('remote', 'http')];

const ids = (section: CatalogSection | undefined) =>
  section?.items.map((item) =>
    item.kind === 'integration' ? item.integration.id : item.server.id,
  );

describe('catalogSections', () => {
  it('on All: recommended (not set up), local servers, categories, remote servers', () => {
    const sections = catalogSections(list, servers, 'all');
    expect(sections.map((section) => section.id)).toEqual([
      'recommended',
      'local',
      'code',
      'communication',
      'design',
      'remote',
    ]);
    expect(ids(sections[0])).toEqual(['sentry', 'vercel']);
  });

  it('does not repeat recommended apps in their category', () => {
    const code = catalogSections(list, servers, 'all').find((section) => section.id === 'code')!;
    expect(ids(code)).toEqual(['github', 'gitlab', 'postgres']);
    expect(code.items.length).toBeLessThanOrEqual(PREVIEW_ROWS);
    expect(code.viewAll).toBeUndefined();
    const design = catalogSections(list, servers, 'all').find((s) => s.id === 'design')!;
    expect(design.viewAll).toBeUndefined();
  });

  it('shows a category in full, sorted by name', () => {
    const [code] = catalogSections(list, servers, 'code');
    expect(ids(code)).toEqual(['github', 'gitlab', 'postgres', 'sentry', 'vercel']);
    expect(code!.viewAll).toBeUndefined();
  });

  it('lists connected and needs-attention on Connected', () => {
    expect(ids(catalogSections(list, servers, 'connected')[0])).toEqual([
      'github',
      'gmail',
      'slack',
    ]);
  });

  it('splits MCP servers by where they run', () => {
    const sections = catalogSections(list, servers, 'mcp');
    expect(sections.map((section) => [section.id, ids(section)])).toEqual([
      ['local', ['fs']],
      ['remote', ['remote']],
    ]);
  });

  it('searches integrations and servers together, ignoring the pill', () => {
    const [results] = catalogSections(list, servers, 'design', '  RE ');
    expect(ids(results)).toEqual(['postgres', 'remote']);
  });

  it('returns nothing for a search with no match', () => {
    expect(catalogSections(list, servers, 'all', 'zzz')).toEqual([]);
  });
});

describe('matchesQuery', () => {
  it('matches account names and handles', () => {
    const item = make('slack', 'communication', {
      accounts: [
        {
          id: 'acc_a',
          method: 'token',
          allowOnHosts: false,
          apiCredentialSet: false,
          apiScopes: [],
          name: 'Koda Community',
          handle: 'koda.slack.com',
          status: 'connected',
          connectedAt: '',
          agentIds: [],
          isDefault: true,
        },
      ],
    });
    expect(matchesQuery(item, 'community')).toBe(true);
    expect(matchesQuery(item, 'discord')).toBe(false);
  });
});

it('L16 AC 1: MCP catalogue entries remain discoverable alongside configured servers', () => {
  const item = make('app', 'mcp', { kind: 'remote-mcp' });
  for (const filter of ['all', 'mcp'] as const) {
    const sections = catalogSections([item], servers, filter);
    expect(sections.flatMap((section) => ids(section))).toContain('app');
  }
});
