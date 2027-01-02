import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { KodaError, type ConnectMethod, type ConnectMode } from '@/services/integrations';
import { fixtureId, type Harness } from '@/services/data/test-harness';
import { useIntegrations } from '../store';
import { ConnectDialog } from './ConnectDialog';
import { setupConnections, testAccount } from './connection-test';

let harness: Harness;
beforeEach(() => {
  harness = setupConnections();
});

function field(name: string, secret = true) {
  return { name, secret, required: true, label: { key: 'integrations.field', params: { name } } };
}

function show(id: string, methods: ConnectMethod[], mode: ConnectMode = { kind: 'new' }) {
  const entry = harness.core.state.connections.entry(id);
  entry.view.available = true;
  entry.methods = methods;
  useIntegrations.getState().openConnect(id, mode);
  const start = vi
    .spyOn(harness.client.integrations, 'startConnect')
    .mockRejectedValueOnce(new KodaError('rpc.forbidden'));
  render(<ConnectDialog />);
  return start;
}

const combos = [
  ['zoom', 'client-credentials', ['clientId', 'clientSecret', 'accountId']],
  ['shopify', 'client-credentials', ['clientId', 'clientSecret']],
  ['shopify', 'token', ['token']],
  ['trello', 'authorize-token', ['token', 'apiKey']],
  ['bitbucket', 'token', ['email', 'token']],
  ['vercel', 'token', ['token']],
  ['whatsapp', 'token', ['token', 'phoneNumberId', 'appSecret']],
  ['youtube', 'token', ['token']],
] as const;

it.each(combos)(
  'L16 AC 23, 27: %s %s keeps its private fields out of the public options',
  async (id, type, names) => {
    const fields = names.map((name) => field(name));
    if (id === 'shopify') fields.push(field('account', false));
    const start = show(
      id,
      [
        {
          type: 'oauth-mcp',
          available: false,
          reason: { key: 'integrations.registration_missing', params: { name: 'Example' } },
        },
        { type, available: true, fields },
      ],
      { kind: 'add' },
    );
    await screen.findByText(/Koda has no app of its own at Example yet/);
    expect(screen.queryByRole('radio')).toBeNull();
    const values: Record<string, string> = {};
    for (const name of names) {
      const input = document.querySelector<HTMLInputElement>('input[name="' + name + '"]');
      if (!input) throw new Error('Missing credential field');
      expect(input.type).toBe('password');
      values[name] = 'fixture-' + name;
      fireEvent.input(input, { target: { value: values[name] } });
    }
    if (id === 'shopify')
      fireEvent.input(screen.getByLabelText('Store subdomain'), { target: { value: 'demo' } });
    await userEvent.click(screen.getByRole('button', { name: /Continue with/ }));
    await waitFor(() => expect(start).toHaveBeenCalledOnce());
    expect(start.mock.calls[0]?.[0]).toEqual({
      id,
      mode: { kind: 'add' },
      method: type,
      input: { secretFormId: expect.any(String), ...(id === 'shopify' ? { account: 'demo' } : {}) },
    });
    expect(harness.callsTo('secrets.submitRequested')).toMatchObject([{ input: { values } }]);
    expect((await screen.findByRole('alert')).textContent).not.toContain('fixture-');
    expect(screen.queryByText(/coming soon|later update/i)).toBeNull();
  },
);

const mixed: ConnectMethod[] = [
  { type: 'oauth-mcp', available: true, preferred: true },
  { type: 'byo-oauth', available: true, fields: [field('clientId', false), field('clientSecret')] },
  { type: 'token', available: true, fields: [field('token')] },
];
const regions = ['us', 'eu', 'au'].map((id) => ({
  id,
  label: id.toUpperCase(),
  ...(id === 'au' ? { mcp: false as const } : {}),
}));

it('L16 AC 27: a browser sign-in leaves out a region without a server, REST sends the selected one', async () => {
  const entry = harness.core.state.connections.entry('intercom');
  entry.view.regions = regions;
  const start = show('intercom', mixed);
  const user = userEvent.setup();
  const region = () => screen.getByRole('combobox', { name: 'Region' });
  expect(await screen.findByRole('radio', { name: 'Browser sign-in' })).toBeChecked();
  expect(region()).toHaveTextContent('US');
  region().focus();
  await user.keyboard('{Enter}');
  expect(await screen.findByRole('option', { name: 'EU' })).toBeVisible();
  expect(screen.queryByRole('option', { name: 'AU' })).toBeNull();
  await user.keyboard('{Escape}');
  await user.click(screen.getByRole('radio', { name: 'API token' }));
  region().focus();
  await user.keyboard('{Enter}');
  await user.click(await screen.findByRole('option', { name: 'AU' }));
  fireEvent.input(screen.getByLabelText('Access token'), { target: { value: 'fixture-token' } });
  await user.click(screen.getByRole('button', { name: /Continue with/ }));
  await waitFor(() => expect(start).toHaveBeenCalledOnce());
  expect(start.mock.calls[0]?.[0].input).toEqual({
    region: 'au',
    secretFormId: expect.any(String),
  });
});

it('L16 AC 4, 27: reconnect binds the Intercom account and region, and shows the actual reason as text', async () => {
  const entry = harness.core.state.connections.entry('intercom');
  const accountId = fixtureId('acc', 'au-app');
  const handle = '<img src=x onerror="bad()">';
  entry.view.regions = regions;
  entry.view.accounts = [
    testAccount('au-app', {
      handle,
      status: 'error',
      statusReason: { key: 'integrations.unreachable' },
      region: 'au',
    }),
  ];
  const mode = { kind: 'reconnect', accountId } as const;
  const start = show('intercom', mixed, mode);
  expect(await screen.findByRole('radio', { name: 'API token' })).toBeChecked();
  expect(screen.queryByRole('radio', { name: 'Browser sign-in' })).toBeNull();
  expect(screen.getByRole('list', { name: 'Not available right now' })).toHaveTextContent(
    'Browser sign-in · Unavailable for this connection',
  );
  expect(screen.getByRole('combobox')).toBeDisabled();
  expect(screen.getByRole('combobox')).toHaveTextContent('AU');
  expect(screen.getByText('The provider could not be reached.')).toBeVisible();
  expect(document.body.textContent).toContain(handle);
  expect(document.querySelector('img[src=x]')).toBeNull();
  fireEvent.input(screen.getByLabelText('Access token'), { target: { value: 'fixture-token' } });
  await userEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
  await waitFor(() => expect(start).toHaveBeenCalledOnce());
  expect(start.mock.calls[0]?.[0]).toMatchObject({
    mode,
    method: 'token',
    input: { region: 'au' },
  });
});

it('L30 AC 15: an unavailable bridge stays gated without fetching its methods', async () => {
  harness.core.state.connections.entry('telegram').view.available = false;
  useIntegrations.getState().openConnect('telegram');
  render(<ConnectDialog />);
  expect(await screen.findByText('Coming soon')).toBeVisible();
  expect(screen.queryByRole('radio')).toBeNull();
  expect(harness.callsTo('integrations.connectMethods')).toHaveLength(0);
});

it.each([
  'gmail',
  'google-calendar',
  'google-drive',
  'youtube',
  'dropbox',
  'microsoft',
  'zoom',
  'github',
  'gitlab',
])(
  'L16 AC 27: %s can use an advertised public app ID without submitting a credential',
  async (id) => {
    const device = id === 'github' || id === 'gitlab';
    const option: ConnectMethod = {
      type: device ? 'device' : 'byo-oauth',
      available: true,
      fields: [field('clientId', false)],
    };
    const start = show(
      id,
      device
        ? [option]
        : [
            {
              type: 'oauth-pkce',
              available: false,
              reason: { key: 'integrations.registration_missing' },
            },
            option,
          ],
    );
    const input = await screen.findByLabelText('App client ID');
    // The only way in that works asks for no choice, and no dead one stands beside it.
    expect(screen.queryByRole('radio')).toBeNull();
    fireEvent.input(input, { target: { value: 'fixture-public-app' } });
    await userEvent.click(screen.getByRole('button', { name: /Continue with/ }));
    await waitFor(() => expect(start).toHaveBeenCalledOnce());
    expect(harness.callsTo('secrets.createForm')).toHaveLength(0);
    expect(start.mock.calls[0]?.[0].input).toEqual({ clientId: 'fixture-public-app' });
  },
);

it('L16 AC 4: Shopify keeps the approved shop and does not send its URL as an account', async () => {
  const entry = harness.core.state.connections.entry('shopify');
  const accountId = fixtureId('acc', 'store');
  entry.view.accounts = [
    testAccount('store', { site: 'https://store.myshopify.com', status: 'expired' }),
  ];
  const start = show(
    'shopify',
    [{ type: 'token', available: true, fields: [field('token'), field('account', false)] }],
    { kind: 'reconnect', accountId },
  );
  const account = await screen.findByLabelText('Store subdomain');
  expect(account).toHaveValue('store');
  expect(account).toHaveAttribute('readonly');
  fireEvent.input(screen.getByLabelText('Access token'), { target: { value: 'fixture-token' } });
  await userEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
  await waitFor(() => expect(start).toHaveBeenCalledOnce());
  expect(start.mock.calls[0]?.[0].input).toEqual({
    account: 'store',
    secretFormId: expect.any(String),
  });
});

it('L16 AC 14, 43: a closed method says its own reason, and the open one carries no warning', async () => {
  show('vercel', [
    { type: 'oauth-mcp', available: false, reason: { key: 'integrations.vendor_auth_changed' } },
    { type: 'token', available: true, fields: [field('token')] },
  ]);
  const closed = await screen.findByRole('list', { name: 'Not available right now' });
  expect(closed).toHaveTextContent(/Browser sign-in.*provider has changed/);
  expect(screen.queryByRole('radio')).toBeNull();
  expect(screen.getByLabelText('Access token')).toHaveAttribute('type', 'password');
  expect(screen.queryByText(/later update|not been verified/i)).toBeNull();
});

it('L16 AC 23: a malformed PostgreSQL method cannot turn a public value into a connection string', async () => {
  show('postgres', [
    { type: 'connection-string', available: true, fields: [field('account', false)] },
  ]);
  expect(await screen.findByRole('list', { name: 'Not available right now' })).toHaveTextContent(
    'Connection string · Unavailable for this connection',
  );
  expect(screen.queryByRole('radio')).toBeNull();
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(screen.getByRole('button', { name: /Continue with/ })).toBeDisabled();
  expect(screen.queryByText(/later update/i)).toBeNull();
});

it.each(['pagerduty', 'bitbucket'])(
  'L16 AC 23, 27: %s uses the protected client form for confidential OAuth',
  async (id) => {
    const start = show(id, mixed);
    await userEvent.click(
      await screen.findByRole('radio', { name: 'Browser sign-in with your own app' }),
    );
    fireEvent.input(screen.getByLabelText('App client ID'), { target: { value: 'public-app' } });
    const secret = screen.getByLabelText('Client secret');
    expect(secret).toHaveAttribute('type', 'password');
    fireEvent.input(secret, { target: { value: 'test-credential' } });
    await userEvent.click(screen.getByRole('button', { name: /Continue with/ }));
    await waitFor(() => expect(start).toHaveBeenCalledOnce());
    expect(secret).toHaveValue('');
    expect(harness.callsTo('secrets.createForm')).toMatchObject([
      { input: { purposeKey: 'integrations.client', target: { id } } },
    ]);
    expect(start.mock.calls[0]?.[0]).toMatchObject({
      method: 'byo-oauth',
      input: { clientId: 'public-app', secretFormId: expect.any(String) },
    });
    expect(JSON.stringify(start.mock.calls)).not.toContain('test-credential');
  },
);
