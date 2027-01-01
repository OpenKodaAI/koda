import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { vi } from 'vitest';
import type * as IntegrationServices from '@/services/integrations';
import type * as Services from '@/services';
import { initI18n } from '@/shared/i18n';
import { TooltipProvider } from '@/design-system/primitives';
import en from '../i18n/en.json';
import pt from '../i18n/pt-BR.json';
import { useIntegrations } from '../store';
import { AddMcpServerDialog } from './AddMcpServerDialog';
import { McpServerRow } from './McpServerRow';
import { McpAgentSwitch } from './mcp/McpAgentSwitch';

const { query, run, catalogue, inventory } = vi.hoisted(() => ({
  query: vi.fn(),
  run: vi.fn(),
  catalogue: vi.fn(),
  inventory: vi.fn(),
}));
vi.mock('@/services', async (original) => ({
  ...(await original<typeof Services>()),
  useQuery: query,
  useCommand: (path: string) => ({ state: 'idle', run: (input: unknown) => run(path, input) }),
}));
vi.mock('@/services/integrations', async (original) => ({
  ...(await original<typeof IntegrationServices>()),
  useIntegrationViews: catalogue,
  useMcpServers: inventory,
}));

const id = 'mcp_' + '0'.repeat(26);
const other = 'mcp_' + '1'.repeat(26);
const accounts = [
  { id: 'acc_work', handle: '@work', status: 'connected' },
  { id: 'acc_home', handle: '@home', status: 'expired' },
];
const server = {
  id,
  name: 'Demo',
  transport: 'http',
  endpoint: 'https://example.test',
  status: 'running',
  toolCount: 1,
  tools: ['read'],
  origin: 'integration',
  accountId: 'acc_work',
  enabled: true,
  config: { headers: [] },
} as const;
const second = { ...server, id: other, name: 'Home', accountId: 'acc_home' };
const refetch = vi.fn();
const ready = { status: 'ready', refetch };
function details(entry: object) {
  query.mockImplementation((path, { id: target, serverId }) => {
    if (path === 'hosts.list') return { ...ready, data: [] };
    if (path === 'mcp.getServer') return { ...ready, data: target === other ? second : entry };
    const changed = serverId === other;
    return {
      ...ready,
      data: {
        toolsHash: (changed ? 'b' : 'a').repeat(64),
        tools: [
          {
            name: 'read',
            state: changed ? 'changed' : 'pending',
            description: changed ? 'new' : 'pending read',
            risk: ['read'],
            previous: changed ? { description: 'old' } : undefined,
          },
        ],
      },
    };
  });
}
function link(search: string) {
  return (
    <MemoryRouter initialEntries={['/integrations?' + search]}>
      <AddMcpServerDialog />
    </MemoryRouter>
  );
}
beforeEach(() => {
  vi.clearAllMocks();
  useIntegrations.setState(useIntegrations.getInitialState());
  initI18n({ integrations: { en, 'pt-BR': pt } }, 'en');
  catalogue.mockReturnValue({
    ...ready,
    data: [{ id: 'demo', name: 'Demo', available: true, accounts }],
  });
  inventory.mockReturnValue({
    ...ready,
    hasMore: false,
    data: [server, second, { ...server, id: 'foreign', accountId: 'acc_else' }],
  });
  details(server);
});
it('L16 AC 16: waits for the final page and binds each decision to the account and displayed hash', async () => {
  inventory.mockReturnValueOnce({ ...ready, hasMore: true, data: [] });
  const { rerender } = render(link('review=demo'));
  expect(screen.getByRole('status')).toBeVisible();
  expect(query).not.toHaveBeenCalled();
  rerender(link('review=demo'));
  expect(screen.getByText(/@work/)).toBeVisible();
  expect(screen.getByText(/@home/)).toBeVisible();
  expect(screen.getByText('old')).toBeVisible();
  expect(screen.getByText('pending read')).toBeVisible();
  expect(run).not.toHaveBeenCalled();
  const decisions = screen.getAllByRole('button', { name: 'Deny' });
  expect(decisions).toHaveLength(2);
  await userEvent.click(decisions[1]!);
  expect(refetch).toHaveBeenCalled();
  expect(run).toHaveBeenCalledWith('mcp.reviewTools', {
    serverId: other,
    toolsHash: 'b'.repeat(64),
    approve: [],
    reject: ['read'],
  });
  fireEvent.click(screen.getAllByRole('button', { name: 'Approve' })[0]!);
  expect(run).toHaveBeenCalledWith('mcp.reviewTools', {
    serverId: id,
    toolsHash: 'a'.repeat(64),
    approve: ['read'],
    reject: [],
  });
});
it('L16 AC 16: exposes retry for a failed page, never falls back to reconnect for missing accounts', () => {
  inventory.mockReturnValueOnce({ status: 'error', refetch, data: [] });
  const { rerender } = render(link('review=gone'));
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(refetch).toHaveBeenCalled();
  rerender(link('review=gone'));
  expect(screen.getByText(/No MCP servers/)).toBeVisible();
  expect(run).not.toHaveBeenCalled();
});
it('L15 AC 5: opens a direct server review independently of inventory', () => {
  details({ ...server, origin: 'user', accountId: undefined });
  render(link('mcp=' + id));
  expect(screen.getByText('pending read')).toBeVisible();
  expect(inventory).not.toHaveBeenCalled();
});
it('L16 AC 4: managed sign-in targets only the owning account and never offers direct credential changes', async () => {
  const user = userEvent.setup();
  render(
    <TooltipProvider>
      <McpServerRow server={{ ...server, tools: [], attention: 'auth' }} />
    </TooltipProvider>,
  );
  await user.click(screen.getByRole('button', { name: 'Actions for Demo' }));
  const menu = within(await screen.findByRole('menu'));
  for (const name of ['Remove', en.mcpManage.signIn, 'Edit server', 'Disable'])
    expect(menu.queryByRole('menuitem', { name })).toBeNull();
  expect(menu.getByText('Restart')).toBeVisible();
  await user.click(menu.getByText('Manage account'));
  expect(useIntegrations.getState()).toMatchObject({
    drawerId: 'demo',
    focusAccountId: 'acc_work',
  });
  await user.click(screen.getByRole('button', { name: 'Reconnect' }));
  expect(useIntegrations.getState()).toMatchObject({
    connectId: 'demo',
    connectMode: { kind: 'reconnect', accountId: 'acc_work' },
  });
  expect(run).not.toHaveBeenCalled();
});
it('L15 AC 22: a managed agent review cannot consent on behalf of an account', async () => {
  details({ ...server, attention: 'consent', enabled: false });
  render(
    <MemoryRouter>
      <McpAgentSwitch id={id} name="Demo" managed enabled={false} />
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByText('Review'));
  expect(await screen.findByRole('link', { name: 'Manage account' })).toHaveAttribute(
    'href',
    '/integrations?integration=demo&account=acc_work',
  );
  expect(screen.queryByText(en.mcpManage.allow)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
  expect(run).not.toHaveBeenCalled();
});
it('L16 AC 16: refuses a reassigned server even if the new owner is in the same group', () => {
  details({ ...server, accountId: second.accountId });
  render(link('review=demo'));
  expect(screen.queryByText('pending read')).toBeNull();
  expect(screen.getByText('old')).toBeVisible();
  expect(run).not.toHaveBeenCalled();
});
it('L15 AC 5: standalone menus still support credential editing and removal', async () => {
  const user = userEvent.setup();
  render(
    <TooltipProvider>
      <McpServerRow server={{ ...server, tools: [], origin: 'user', accountId: undefined }} />
    </TooltipProvider>,
  );
  await user.click(screen.getByRole('button', { name: 'Actions for Demo' }));
  const menu = within(await screen.findByRole('menu'));
  for (const name of ['Remove', en.mcpManage.signIn, 'Edit server'])
    expect(menu.getByRole('menuitem', { name })).toBeVisible();
  expect(menu.queryByText('Manage account')).toBeNull();
});
it('L16 AC 16: unavailable inventory is distinct from an empty review', () => {
  inventory.mockReturnValue({ status: 'unavailable', data: [] });
  render(link('review=demo'));
  expect(screen.getByText(/Coming soon/i)).toBeVisible();
  expect(query).not.toHaveBeenCalled();
});
it('L15 AC 11: missing account metadata never falls back to raw server consent', () => {
  details({ ...server, accountId: undefined, attention: 'consent', enabled: false });
  render(link('mcp=' + id));
  expect(screen.getByRole('alert')).toBeVisible();
  expect(screen.queryByText(en.mcpManage.allow)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
  expect(run).not.toHaveBeenCalled();
});
it('L16 AC 16: a managed auth warning keeps pending tools separate from provider status', () => {
  initI18n({ integrations: { en, 'pt-BR': pt } }, 'pt-BR');
  details({ ...server, attention: 'auth' });
  render(link('mcp=' + id));
  expect(screen.getByText(/@work/)).toBeVisible();
  expect(screen.getByText('pending read')).toBeVisible();
  expect(screen.getByText(pt.status.connected)).toBeVisible();
  expect(screen.queryByText(pt.mcpManage.signIn)).toBeNull();
});
it('L15 AC 22: account activation remains with the integration even when disabled', () => {
  details({ ...server, enabled: false });
  render(link('mcp=' + id));
  expect(screen.queryByText(en.mcpManage.preview)).toBeNull();
  expect(screen.getByText('pending read')).toBeVisible();
  expect(run).not.toHaveBeenCalled();
});
it('L16 AC 17: changed vendor auth offers a fresh MCP draft without transferring credentials', async () => {
  const account = {
    ...accounts[0],
    status: 'error',
    statusReason: { key: 'integrations.vendor_auth_changed' },
  };
  catalogue.mockReturnValue({
    ...ready,
    data: [{ id: 'demo', available: true, accounts: [account] }],
  });
  render(
    <TooltipProvider>
      <McpServerRow server={{ ...server, tools: [], attention: 'auth' }} />
    </TooltipProvider>,
  );
  await userEvent.click(screen.getByRole('button', { name: en.noResults.addMcp }));
  expect(useIntegrations.getState()).toMatchObject({
    connectId: null,
    mcpDialogOpen: true,
    mcpPrefill: 'demo',
  });
  expect(run).not.toHaveBeenCalled();
});
