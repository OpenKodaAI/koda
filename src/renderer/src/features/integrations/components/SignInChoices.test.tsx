import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { KodaError } from '@/services/integrations';
import type { Harness } from '@/services/data/test-harness';
import { useIntegrations } from '../store';
import { ConnectDialog } from './ConnectDialog';
import { setupConnections } from './connection-test';

let harness: Harness;
const opened = vi.fn();
beforeEach(() => {
  harness = setupConnections();
  opened.mockReset();
  vi.spyOn(window, 'open').mockImplementation(opened);
});
/** The dialog as the bundled catalogue feeds it. */
async function open(id: string) {
  useIntegrations.getState().openConnect(id);
  render(<ConnectDialog />);
  await screen.findByRole('button', { name: /Continue with/ });
  const radios = screen.queryAllByRole('radio');
  for (const radio of radios) expect(radio).toBeEnabled();
  expect(document.body.textContent).not.toMatch(/has not been verified|needs an app registration/);
  return radios;
}

it.each(['linear', 'notion', 'supabase', 'hugging-face', 'trello', 'airtable'])(
  'L16 AC 54: %s opens on the browser sign-in and asks for nothing',
  async (id) => {
    const radios = await open(id);
    if (radios.length) expect(screen.getByRole('radio', { name: 'Browser sign-in' })).toBeChecked();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByRole('button', { name: /Continue with/ })).toBeEnabled();
  },
);

it('L16 AC 55: Dropbox leads through an app of one’s own and ends in the browser', async () => {
  const user = userEvent.setup();
  const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
  const start = vi
    .spyOn(harness.client.integrations, 'startConnect')
    .mockRejectedValueOnce(new KodaError('integrations.method_unavailable'));
  expect(await open('dropbox')).toHaveLength(0);
  expect(screen.getByText(/an app that you create at Dropbox/)).toBeVisible();
  const steps = within(screen.getByRole('list', { name: 'Set it up' }));
  expect(steps.getByText(/allow public clients/)).toBeVisible();
  const redirect = 'http://127.0.0.1:47613/oauth/callback';
  expect(steps.getByText(redirect)).toBeVisible();
  await user.click(steps.getByRole('button', { name: 'Copy ' + redirect }));
  expect(write).toHaveBeenCalledWith(redirect);
  expect(steps.getByText('files.content.write')).toBeVisible();
  await user.click(steps.getByRole('button', { name: 'Open dropbox.com' }));
  expect(opened.mock.calls[0]?.[0]).toBe('https://www.dropbox.com/developers/apps/create');
  await user.type(screen.getByLabelText('App client ID'), 'public-app');
  await user.click(screen.getByRole('button', { name: /Continue with/ }));
  await waitFor(() => expect(start).toHaveBeenCalledOnce());
  expect(start.mock.calls[0]?.[0]).toMatchObject({
    method: 'byo-oauth',
    input: { clientId: 'public-app' },
  });
  expect(screen.queryByLabelText('Client secret')).toBeNull();
});

it('L16 AC 55: Google asks for the secret that its desktop app gets, and Slack opens with a manifest', async () => {
  const user = userEvent.setup();
  await open('gmail');
  expect(screen.getByText(/an app that you create at Google/)).toBeVisible();
  expect(screen.getByLabelText('Client secret')).toHaveAttribute('type', 'password');
  useIntegrations.getState().openConnect('slack');
  const own = { name: 'Browser sign-in with your own app' };
  await user.click(await screen.findByRole('radio', own));
  await user.click(screen.getByRole('button', { name: 'Open api.slack.com' }));
  const page = new URL(String(opened.mock.calls[0]?.[0]));
  expect(JSON.parse(page.searchParams.get('manifest_json') ?? '')).toMatchObject({
    oauth_config: { pkce_enabled: true },
  });
  expect(screen.queryByLabelText('Client secret')).toBeNull();
});

it.each([true, false])(
  'L16 AC 56: a closed way in says what is missing only when no other is left (%s)',
  async (left) => {
    const entry = harness.core.state.connections.entry('github');
    const missing = { key: 'integrations.cli_missing', params: { tool: 'gh' } };
    entry.methods = entry.methods
      .filter(({ type }) => left || type === 'cli')
      .map((method) =>
        method.type === 'cli' ? { ...method, available: false, reason: missing } : method,
      );
    if (left) {
      await open('github');
      expect(screen.queryByText(/gh auth login/)).toBeNull();
      expect(screen.queryByRole('radio', { name: 'Local CLI' })).toBeNull();
      return;
    }
    useIntegrations.getState().openConnect('github');
    render(<ConnectDialog />);
    expect(await screen.findByText(/gh auth login/)).toBeVisible();
    expect(screen.queryByRole('button', { name: /Continue with/ })).toBeNull();
  },
);

it('L16 AC 56: only a failed attempt says that nobody has confirmed the connection, with a way to report it', async () => {
  const user = userEvent.setup();
  vi.spyOn(harness.client.integrations, 'startConnect').mockRejectedValueOnce(
    new KodaError('integrations.method_unavailable'),
  );
  await open('linear');
  expect(screen.queryByRole('link', { name: 'Report it' })).toBeNull();
  await user.click(screen.getByRole('button', { name: /Continue with/ }));
  expect(await screen.findByRole('link', { name: 'Report it' })).toHaveAttribute(
    'href',
    'https://github.com/OpenKodaAI/koda/issues/new',
  );
});

it('L16 AC 27: a browser sign-in offers only the sites with a server of the vendor', async () => {
  const user = userEvent.setup();
  await open('intercom');
  const region = () => screen.getByRole('combobox', { name: 'Region' });
  await user.click(region());
  expect((await screen.findAllByRole('option')).map((o) => o.textContent)).toEqual(['US', 'EU']);
  await user.keyboard('{Escape}');
  await user.click(screen.getByRole('radio', { name: 'API token' }));
  await user.click(region());
  expect((await screen.findAllByRole('option')).map((o) => o.textContent)).toEqual([
    'US',
    'EU',
    'AU',
  ]);
});

it('L16 §5.2: GitHub says before the code flow, and only there, who takes the access back', async () => {
  const user = userEvent.setup();
  await open('github');
  expect(screen.queryByText(/take the access back on GitHub/)).toBeNull();
  await user.click(screen.getByRole('radio', { name: 'Browser sign-in with a code' }));
  expect(screen.getByText(/take the access back on GitHub/)).toBeVisible();
  expect(screen.getByRole('button', { name: 'I use my own server' })).toBeVisible();
});

it('L16 §5.2: Datadog offers its sites and no address of a server, which the Core would refuse', async () => {
  await open('datadog');
  expect(screen.getByRole('combobox', { name: 'Region' })).toBeVisible();
  expect(screen.queryByLabelText('Server or site URL')).toBeNull();
});
