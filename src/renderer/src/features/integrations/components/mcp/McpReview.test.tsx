import type * as Services from '@/services';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { vi } from 'vitest';
import { initI18n } from '@/shared/i18n';
import en from '../../i18n/en.json';
import pt from '../../i18n/pt-BR.json';
const { commands, query } = vi.hoisted(() => ({ commands: vi.fn(), query: vi.fn() }));
initI18n({ integrations: { en, 'pt-BR': pt } }, 'en');
import { McpAgentSwitch } from './McpAgentSwitch';
import { McpReview } from './McpReview';

vi.mock('@/services', async (importOriginal) => ({
  ...(await importOriginal<typeof Services>()),
  useQuery: query,
  useCommand: commands,
  useConnection: () => ({ state: 'ready', capabilities: null }),
}));
const id = 'mcp_' + '0'.repeat(26);
const toolsHash = 'b'.repeat(64);
const configHash = 'a'.repeat(64);
const tool = {
  name: 'read',
  state: 'changed',
  description: 'new',
  risk: ['read'],
  previous: { description: 'old', inputSchema: { type: 'object' } },
  inputSchema: { type: 'number' },
};
const inventory = { toolsHash, tools: [tool] };
function setup(
  enabled: boolean,
  attention?: string,
  managed?: { origin: string } | { accountId: string },
  agent = false,
) {
  const run = vi.fn().mockResolvedValue(inventory);

  commands.mockImplementation((path) => ({
    state: 'idle',
    error: undefined,
    run: (input: unknown) => run(path, input),
  }));
  query.mockImplementation((path) => ({
    status: 'ready',
    refetch: vi.fn(),
    refetching: false,
    error: undefined,
    data:
      path === 'mcp.listTools'
        ? inventory
        : path === 'hosts.list'
          ? []
          : {
              id,
              ...managed,
              enabled,
              attention,
              configHash,
              config: { headers: [], authKind: 'oauth' },
              consentSummary: {
                endpoint: 'stdio',
                sandboxed: false,
                envKeys: [],
                appOrigins: [],
                sandboxHosts: [],
                files: [],
                statements: [],
              },
            },
  }));
  render(agent ? <McpAgentSwitch id={id} name="Demo" enabled={enabled} /> : <McpReview id={id} />);
  return run;
}
it('L15 AC 1, 22: consent precedes preview and enable requires the reviewed hash', async () => {
  const run = setup(false, 'consent');
  expect(screen.queryByText(en.mcpManage.signIn)).toBeNull();
  expect(run).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText(en.mcpManage.allow));
  await waitFor(() => expect(run).toHaveBeenCalledWith('mcp.consent', { id, configHash }));
  expect(run).toHaveBeenCalledTimes(1);
});
it('L15 AC 22: only sends the returned tools hash after showing the preview', async () => {
  const run = setup(false);
  fireEvent.click(screen.getByText(en.mcpManage.preview));
  await screen.findByText('new');
  expect(run.mock.calls).toEqual([['mcp.previewTools', { id }]]);
  fireEvent.click(screen.getByText('Enable'));
  expect(run).toHaveBeenCalledWith('mcp.setEnabled', { id, enabled: true, toolsHash });
});
it('L15 AC 5: shows changed schemas and rejects a named tool at the displayed hash', () => {
  const run = setup(true);
  expect(screen.getByText('old')).toBeVisible();
  expect(screen.getByText(/"number"/)).toBeVisible();
  fireEvent.click(screen.getByText('Deny'));
  expect(run).toHaveBeenCalledWith('mcp.reviewTools', {
    serverId: id,
    toolsHash,
    approve: [],
    reject: ['read'],
  });
});

it('L15 AC 22: agent editor opens review and never activates without a preview', async () => {
  const run = setup(false, undefined, undefined, true);
  fireEvent.click(screen.getByLabelText('Demo'));
  const button = await screen.findByText(en.mcpManage.preview);
  expect(run).not.toHaveBeenCalled();
  fireEvent.click(button);
  await screen.findByText('new');
  fireEvent.click(screen.getByText('Enable'));
  expect(run.mock.calls).toEqual([
    ['mcp.previewTools', { id }],
    ['mcp.setEnabled', { id, enabled: true, toolsHash }],
  ]);
});
it('L15 AC 43: a reviewed OAuth server exposes sign-in alongside tool review after consent', () => {
  const run = setup(true);
  expect(screen.getByText(en.mcpManage.signIn)).toBeVisible();
  expect(screen.getByText('old')).toBeVisible();
  expect(run).not.toHaveBeenCalled();
});

it.each([{ origin: 'integration' }, { accountId: 'acc_' + '0'.repeat(26) }])(
  'L15 AC 43: managed server tools offer no raw consent or sign-in for %j',
  (managed) => {
    setup(true, 'consent', managed);
    expect(screen.queryByText(en.mcpManage.allow)).toBeNull();
    expect(screen.queryByText(en.mcpManage.signIn)).toBeNull();
    expect(screen.getByText('old')).toBeVisible();
  },
);

it('L15 AC 43: an agent grant requesting authorization requires sign-in before preview', async () => {
  const run = setup(false, 'auth', undefined, true);
  fireEvent.click(screen.getByLabelText('Demo'));
  await waitFor(() => expect(query).toHaveBeenCalledWith('mcp.getServer', { id }));
  expect(screen.queryByText(en.mcpManage.signIn)).toBeVisible();
  expect(screen.queryByText(en.mcpManage.preview)).toBeNull();
  expect(run).not.toHaveBeenCalled();
});
