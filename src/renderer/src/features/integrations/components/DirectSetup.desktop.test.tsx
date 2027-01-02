import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { connectionChoices } from '@koda/contracts/integration-fields';
import { KodaError, type ConnectMethod } from '@/services/integrations';
import type { Harness } from '@/services/data/test-harness';
import type * as TargetModule from '@/services/target';
import { useIntegrations } from '../store';
import { ConnectDialog } from './ConnectDialog';
import { setupConnections } from './connection-test';

vi.mock('@/services/target', async (original) => ({
  ...(await original<typeof TargetModule>()),
  KODA_TARGET: 'desktop',
}));

/** The real catalogue, as `vite.shared.ts` hands it to the mock Core. */
declare const __KODA_MOCK_CONNECTIONS__: ReturnType<typeof connectionChoices>;
const catalogue = __KODA_MOCK_CONNECTIONS__;
let harness: Harness;
let opened: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  harness = setupConnections();
  opened = vi.spyOn(window, 'open').mockReturnValue(null);
});

/** The methods of the real catalogue, as the Core offers them: closed without Koda's own client. */
function show(id: string, direct = false) {
  const entry = harness.core.state.connections.entry(id);
  entry.view.available = true;
  entry.methods = (catalogue.find((row) => row.id === id)?.auth ?? []).map(
    ({ missingClient, ...method }) =>
      ({
        ...method,
        available: !missingClient && method.type !== 'cli',
        ...(missingClient ? { reason: { key: 'integrations.registration_missing' } } : {}),
      }) as ConnectMethod,
  );
  const { integrations } = harness.client;
  const start = vi
    .spyOn(integrations, 'startConnect')
    .mockRejectedValue(new KodaError('rpc.forbidden'));
  const take = vi.spyOn(integrations, 'takeCopied');
  useIntegrations.getState()[direct ? 'signIn' : 'openConnect'](id);
  render(
    <StrictMode>
      <ConnectDialog />
    </StrictMode>,
  );
  return { start, take };
}
const found = (value: object | null) => ({ value: { found: value }, changeSeq: 1 }) as never;
const back = () => act(async () => void window.dispatchEvent(new Event('focus')));

it('L16 AC 41: no app of the catalogue offers a way in that does not work', async () => {
  for (const { id, auth } of catalogue.filter((row) => row.auth.length)) {
    if (!auth.some((method) => method.missingClient)) continue;
    show(id);
    await screen.findByRole('button', { name: /Continue with/ });
    for (const radio of screen.queryAllByRole('radio')) expect(radio).toBeEnabled();
    const radios = screen.queryAllByRole('radio');
    if (radios.length) expect(radios[0]).toBeChecked();
    expect(screen.queryByText(/needs an app registration/)).toBeNull();
    act(() => useIntegrations.getState().openConnect(null));
    document.body.replaceChildren();
  }
});

it('L16 AC 43: opens the page that makes the token, filled in, and connects with what was copied there', async () => {
  const { start, take } = show('github');
  const user = userEvent.setup();
  take.mockResolvedValueOnce(found(null));
  await user.click(await screen.findByRole('button', { name: 'Open github.com' }));
  const page = new URL(String(opened.mock.calls[0]?.[0]));
  expect(page.pathname).toBe('/settings/personal-access-tokens/new');
  expect(page.searchParams.get('contents')).toBe('write');
  expect(take).toHaveBeenLastCalledWith(
    { id: 'github', method: 'token', begin: true },
    expect.anything(),
  );
  take.mockResolvedValueOnce(found(null));
  await back();
  expect(start).not.toHaveBeenCalled();
  const secretFormId = 'sfm_01JGFJJZ00000000000000TEST';
  take.mockResolvedValueOnce(found({ field: 'token', secretFormId }));
  await back();
  await waitFor(() => expect(start).toHaveBeenCalledOnce());
  expect(start.mock.calls[0]?.[0]).toEqual({
    id: 'github',
    mode: { kind: 'new' },
    method: 'token',
    input: { secretFormId },
  });
  // The Core answered its own form: this window never had the secret.
  expect(harness.callsTo('secrets.createForm')).toHaveLength(0);
});

it('L16 AC 43: does not look at the clipboard before a page was opened', async () => {
  const { take } = show('github');
  await screen.findByRole('button', { name: 'Open github.com' });
  await back();
  expect(take).not.toHaveBeenCalled();
});

it('L16 AC 43: takes an ID and a secret one after the other', async () => {
  const { start, take } = show('gmail');
  const user = userEvent.setup();
  take.mockResolvedValueOnce(found(null));
  await user.click(await screen.findByRole('button', { name: 'Open console.cloud.google.com' }));
  const value = '123-abc.apps.googleusercontent.com';
  take.mockResolvedValueOnce(found({ field: 'clientId', value }));
  await back();
  expect(await screen.findByLabelText('App client ID')).toHaveValue(value);
  expect(start).not.toHaveBeenCalled();
  const secretFormId = 'sfm_01JGFJJZ00000000000000TEST';
  take.mockResolvedValueOnce(found({ field: 'clientSecret', secretFormId }));
  await back();
  await waitFor(() => expect(start).toHaveBeenCalledOnce());
  expect(start.mock.calls[0]?.[0].input).toEqual({ clientId: value, secretFormId });
});

it('L16 AC 43: a secret that came first waits for the rest, and can be taken back', async () => {
  const { start, take } = show('gmail');
  const user = userEvent.setup();
  take.mockResolvedValueOnce(found(null));
  await user.click(await screen.findByRole('button', { name: /Open console/ }));
  take.mockResolvedValueOnce(
    found({ field: 'clientSecret', secretFormId: 'sfm_01JGFJJZ00000000000000TEST' }),
  );
  await back();
  expect(await screen.findByText('Client secret copied')).toBeVisible();
  expect(screen.queryByLabelText('Client secret')).toBeNull();
  expect(start).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Change' }));
  expect(screen.getByLabelText('Client secret')).toHaveValue('');
});

it('L16 AC 44: a pasted token that Koda recognises connects, a typed one waits for the button', async () => {
  const { start } = show('github');
  const token = await screen.findByLabelText('Access token');
  const value = 'ghp_' + 'a1'.repeat(18);
  fireEvent.input(token, { target: { value }, inputType: 'insertText' });
  expect(start).not.toHaveBeenCalled();
  fireEvent.input(token, { target: { value: 'something else' }, inputType: 'insertFromPaste' });
  expect(start).not.toHaveBeenCalled();
  fireEvent.input(token, { target: { value: ` ${value} ` }, inputType: 'insertFromPaste' });
  await waitFor(() => expect(start).toHaveBeenCalledOnce());
  expect(harness.callsTo('secrets.submitRequested')).toMatchObject([
    { input: { values: { token: value } } },
  ]);
});

it('L16 AC 43: an address that needs a value asks for it first', async () => {
  show('trello');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('radio', { name: 'API key and token' }));
  const pages = await screen.findAllByRole('button', { name: 'Open trello.com' });
  const allow = pages[1];
  if (!allow) throw new Error('missing step');
  await user.click(allow);
  expect(opened).not.toHaveBeenCalled();
  const key = document.querySelector<HTMLInputElement>('input[name=apiKey]');
  expect(key).toHaveFocus();
  await user.type(key as HTMLInputElement, 'a b');
  await user.click(allow);
  expect(String(opened.mock.calls[0]?.[0])).toMatch(/\/1\/authorize\?.*&key=a%20b$/);
});

it('L16 AC 42: a press on the app begins a sign-in that asks for nothing, once', async () => {
  const { start } = show('linear', true);
  start.mockReset();
  start.mockResolvedValue({ value: { flowId: 'icf_test' }, changeSeq: 1 } as never);
  await waitFor(() => expect(start).toHaveBeenCalledOnce());
  expect(start.mock.calls[0]?.[0]).toMatchObject({ id: 'linear', method: 'oauth-mcp' });
  const cancel = vi.spyOn(harness.client.integrations, 'cancelConnect');
  await userEvent.click(await screen.findByRole('button', { name: 'Connect another way' }));
  expect(cancel).toHaveBeenCalledWith(
    expect.objectContaining({ flowId: 'icf_test' }),
    expect.anything(),
  );
  expect(await screen.findByRole('radio', { name: 'API token' })).toBeEnabled();
  expect(start).toHaveBeenCalledOnce();
});

it('L16 AC 42: a sign-in that could not begin shows the form and why', async () => {
  const { start } = show('linear', true);
  expect(await screen.findByRole('alert')).toBeVisible();
  expect(screen.getByRole('button', { name: /Continue with/ })).toBeVisible();
  expect(start).toHaveBeenCalledOnce();
});

it('L16 AC 42: a link into the app never begins a sign-in by itself', async () => {
  const { start } = show('linear');
  await screen.findByRole('button', { name: /Continue with/ });
  await act(async () => {});
  expect(start).not.toHaveBeenCalled();
});
