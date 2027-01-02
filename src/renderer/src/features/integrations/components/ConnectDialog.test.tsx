import { render, screen, waitFor, act, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { initI18n } from '@/shared/i18n';
import { useIntegrations } from '../store';
import { ConnectDialog } from './ConnectDialog';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import type { FrameHandler } from '@/services/data/streams';

const api = vi.hoisted(() => ({
  overrides: vi.fn(),
  run: vi.fn(),
  open: vi.fn(),
  listen: vi.fn(),
  unsubscribe: vi.fn(),
  refresh: vi.fn(),
  refetch: vi.fn(async () => {}),
}));
vi.mock('@/services/data/hooks', () => ({
  runCommand: api.run,
  useCommand: () => ({ run: api.run }),
  useQuery: () => ({
    status: 'ready',
    data: api.overrides() ?? [
      { type: 'device', available: true },
      {
        type: 'token',
        available: true,
        fields: [
          {
            name: 'token',
            label: { key: 'integrations.connect.apiKey' },
            secret: true,
            required: true,
          },
        ],
      },
    ],
  }),
  useConnection: () => ({ state: 'ready', capabilities: null }),
  useDataLayer: () => ({ subscribeStream: api.listen }),
}));
vi.mock('@/services/integrations', () => ({
  useIntegrationViews: () => ({
    status: 'ready',
    data: [
      { id: 'github', name: 'GitHub', brand: 'github', accounts: [], available: true, scopes: [] },
    ],
    refetch: api.refetch,
  }),
}));
vi.mock('@/services/agents', () => ({ useAgentViews: () => ({ status: 'ready', data: [] }) }));
vi.mock('../lib/connection', () => ({
  openConnection: api.open,
  supported: (method: { available: boolean }) => method.available,
  httpsLink: () => undefined,
}));
vi.mock('../lib/commands', () => ({ refreshIntegrations: api.refresh, setMembers: vi.fn() }));
beforeEach(() => {
  vi.clearAllMocks();
  api.overrides.mockReset();
  initI18n({ integrations: { en, 'pt-BR': ptBR } }, 'en');
  api.run.mockResolvedValue({ ok: true });
  api.listen.mockReturnValue(api.unsubscribe);
  useIntegrations.getState().openConnect('github');
});
afterEach(cleanup);

it('L16 AC 38: cancelling before start resolves cancels the late flow without subscribing', async () => {
  let resolve: ((flow: { flowId: string }) => void) | undefined;
  api.open.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const user = userEvent.setup();
  render(<ConnectDialog />);
  await user.click(screen.getByRole('button', { name: 'Continue with GitHub' }));
  expect(api.open).toHaveBeenCalledOnce();
  await user.keyboard('{Escape}');
  await waitFor(() => expect(useIntegrations.getState().connectId).toBeNull());
  await act(async () => {
    resolve?.({ flowId: 'delayed-flow' });
  });
  expect(api.run).toHaveBeenCalledWith('integrations.cancelConnect', { flowId: 'delayed-flow' });
  expect(api.listen).not.toHaveBeenCalled();
});
it('L16 AC 3: duplicate notice comes from the completed stream and never triggers a second sign-in', async () => {
  api.open.mockResolvedValueOnce({ flowId: 'completed-flow' });
  const user = userEvent.setup();
  render(<ConnectDialog />);
  await user.click(screen.getByRole('radio', { name: 'API token' }));
  await user.type(screen.getByLabelText('API key'), 'canary');
  expect(JSON.stringify(useIntegrations.getState())).not.toContain('canary');
  await user.click(screen.getByRole('button', { name: 'Continue with GitHub' }));
  await waitFor(() => expect(api.listen).toHaveBeenCalled());
  const receive = api.listen.mock.calls.at(-1)?.[2] as FrameHandler;
  await act(async () => {
    await receive({
      type: 'items',
      items: [
        { state: 'completed', accountId: 'acc_one', notice: { key: 'integrations.core.copied' } },
      ],
      cursor: 2,
    });
  });
  expect(screen.getByText('Copied')).toBeTruthy();
  expect(api.refresh).toHaveBeenCalledOnce();
  expect(api.open).toHaveBeenCalledOnce();
  expect(screen.queryByDisplayValue('canary')).toBeNull();
});

async function pressOutside(user: ReturnType<typeof userEvent.setup>) {
  // Radix listens for a press outside from the next task on.
  await act(() => new Promise((done) => setTimeout(done, 0)));
  const scrim = document.querySelector('.bg-scrim');
  if (!scrim) throw new Error('no scrim');
  await user.pointer({ keys: '[MouseLeft]', target: scrim });
}
it('L16 AC 41: a click beside the dialog does not end a sign-in that waits in the browser', async () => {
  api.open.mockResolvedValueOnce({ flowId: 'waiting-flow' });
  const user = userEvent.setup({ pointerEventsCheck: 0 });
  render(<ConnectDialog />);
  await user.click(screen.getByRole('button', { name: 'Continue with GitHub' }));
  await waitFor(() => expect(api.listen).toHaveBeenCalled());
  await pressOutside(user);
  expect(useIntegrations.getState().connectId).toBe('github');
  expect(api.run).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  await waitFor(() =>
    expect(api.run).toHaveBeenCalledWith('integrations.cancelConnect', { flowId: 'waiting-flow' }),
  );
});
it('L16 AC 41: with nothing at work a click beside the dialog closes it', async () => {
  const user = userEvent.setup({ pointerEventsCheck: 0 });
  render(<ConnectDialog />);
  await pressOutside(user);
  await waitFor(() => expect(useIntegrations.getState().connectId).toBeNull());
});
it.each([
  ['mcp.oauth_denied', undefined, /not allowed in the browser/],
  ['mcp.oauth_exchange_failed', 'invalid_client', /client ID or the secret/],
  ['mcp.oauth_exchange_failed', 'something_new', /did not complete it/],
  ['mcp.oauth_timed_out', undefined, /not finished in time/],
])('L16 AC 42: %s with reason %s says which step failed', async (code, reason, text) => {
  api.open.mockResolvedValueOnce({ flowId: 'failing-flow' });
  const user = userEvent.setup();
  render(<ConnectDialog />);
  await user.click(screen.getByRole('button', { name: 'Continue with GitHub' }));
  await waitFor(() => expect(api.listen).toHaveBeenCalled());
  const receive = api.listen.mock.calls.at(-1)?.[2] as FrameHandler;
  const message = { key: code, ...(reason ? { params: { reason } } : {}) };
  await act(async () => {
    await receive({
      type: 'items',
      items: [{ state: 'failed', error: { code, retryable: false, message } }],
      cursor: 1,
    });
  });
  expect(screen.getByRole('alert').textContent).toMatch(text);
});

it('L16 AC 14: a reviewed fallback is selected and the user can still choose another method', async () => {
  api.overrides.mockReturnValue([
    { type: 'device', available: true },
    { type: 'token', available: true, preferred: true },
  ]);
  const user = userEvent.setup();
  render(<ConnectDialog />);
  const token = screen.getByRole<HTMLInputElement>('radio', { name: 'API token' });
  expect(token.checked).toBe(true);
  await user.click(screen.getByRole('radio', { name: 'Browser sign-in with a code' }));
  expect(token.checked).toBe(false);
});

it('L16 AC 1: switching token variants replaces the fields and submits the exact reviewed option', async () => {
  const fields = ['token', 'applicationKey'].map((name) => ({
    name,
    secret: true,
    required: true,
    label: { key: 'integrations.field', params: { name } },
  }));
  const methods = [
    { type: 'token', available: true, fields: fields.slice(0, 1) },
    { type: 'token', available: true, fields },
  ];
  api.overrides.mockReturnValue(methods);
  api.open.mockResolvedValueOnce({ flowId: 'variant' });
  const user = userEvent.setup();
  render(<ConnectDialog />);
  const radios = screen.getAllByRole<HTMLInputElement>('radio');
  const first = document.querySelector<HTMLInputElement>('input[name=token]');
  if (!first || !radios[1]) throw new Error('missing form');
  await user.type(first, 'fixture');
  await user.click(radios[1]);
  expect(radios[1].checked).toBe(true);
  expect(first.isConnected).toBe(false);
  expect(screen.queryByDisplayValue('fixture')).toBeNull();
  const inputs = document.querySelectorAll<HTMLInputElement>('input[type=password]');
  expect(inputs.length).toBe(2);
  for (const input of inputs) await user.type(input, 'example');
  await user.click(screen.getByRole('button', { name: 'Continue with GitHub' }));
  await waitFor(() => expect(api.open).toHaveBeenCalledOnce());
  expect(api.open.mock.calls[0]?.[2]).toEqual(methods[1]);
});
