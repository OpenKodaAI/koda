import type { McpServer } from '@/domain';
import type { CatalogueItem as Integration } from '@/services/integrations';
import { catalogSections, matchesQuery, type CatalogSection } from './filter';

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
  it('puts what is connected first, with the servers, then what can be added', () => {
    const sections = catalogSections(list, servers);
    expect(sections.map((section) => [section.id, ids(section)])).toEqual([
      ['connected', ['github', 'gmail', 'slack', 'fs', 'remote']],
      ['recommended', ['sentry', 'vercel']],
      ['code', ['gitlab', 'postgres']],
      ['design', ['figma']],
    ]);
  });

  it('searches integrations and servers together, in one list', () => {
    const sections = catalogSections(list, servers, '  RE ');
    expect(sections.map((section) => [section.id, ids(section)])).toEqual([
      ['results', ['postgres', 'remote']],
    ]);
  });

  it('returns nothing for a search with no match', () => {
    expect(catalogSections(list, servers, 'zzz')).toEqual([]);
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
  expect(catalogSections([item], servers).flatMap((section) => ids(section))).toContain('app');
});
