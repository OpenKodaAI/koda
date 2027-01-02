import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { KodaError } from '@/services/integrations';
import { fixtureId } from '@/services/data/test-harness';
import { useIntegrations } from '../store';
import { ConnectDialog } from './ConnectDialog';
import { postgresHarness, testAccount } from './connection-test';

const marker = 'private-connection-canary';
const uri = 'postgresql://reader:' + marker + '@db.example.test:5433/demo';

const edit = (node: HTMLElement, value: string) => fireEvent.input(node, { target: { value } });
const submit = () => screen.getByRole('button', { name: /Continue with Postgres|^Reconnect$/ });
const secret = () => screen.getByLabelText<HTMLInputElement>('Database connection string');
const timeout = () => screen.getByRole('spinbutton', { name: 'Query timeout (seconds)' });

async function open() {
  render(<ConnectDialog />);
  await screen.findByLabelText('Database connection string');
  return userEvent.setup();
}

async function weaken(user: ReturnType<typeof userEvent.setup>, name: RegExp) {
  const tls = screen.getByRole('combobox', { name: 'Transport security' });
  tls.focus();
  await user.keyboard('{Enter}');
  await user.click(await screen.findByRole('option', { name }));
}

it('L16 AC 23, 28: defaults to verified TLS and only the bound Secure Form receives the URI', async () => {
  const harness = postgresHarness();
  const start = vi
    .spyOn(harness.client.integrations, 'startConnect')
    .mockRejectedValueOnce(new KodaError('rpc.timeout'));
  const log = vi.spyOn(console, 'error');
  const user = await open();
  expect(screen.getByRole('combobox')).toHaveTextContent('verify-full');
  expect(timeout()).toHaveValue(30);
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(secret()).toHaveAttribute('type', 'password');
  edit(secret(), uri);
  expect(JSON.stringify(useIntegrations.getState())).not.toContain(marker);
  for (const value of ['0', '301', '1.5', '']) {
    edit(timeout(), value);
    expect(submit()).toBeDisabled();
  }
  expect(harness.callsTo('secrets.createForm')).toHaveLength(0);
  edit(timeout(), '300');
  await user.click(submit());
  expect(secret()).toHaveValue('');
  expect(await screen.findByRole('alert')).toHaveTextContent('This took too long');
  expect(start).toHaveBeenCalledOnce();
  const input = start.mock.calls[0]?.[0];
  expect(input).toEqual({
    id: 'postgres',
    mode: { kind: 'new' },
    method: 'connection-string',
    input: {
      secretFormId: expect.stringMatching(/^sfm_/),
      postgres: { tls: 'verify-full', timeoutSeconds: 300 },
    },
  });
  expect(harness.callsTo('secrets.submitRequested')).toMatchObject([
    {
      input: { requestId: input?.input?.secretFormId, values: { connectionString: uri } },
    },
  ]);
  expect(harness.callsTo('secrets.cancelRequested')).toMatchObject([
    { input: { requestId: input?.input?.secretFormId } },
  ]);
  expect(
    JSON.stringify([
      input,
      log.mock.calls,
      harness.toasts,
      harness.notices,
      harness.states,
      harness.calls.filter((c) => c.path !== 'secrets.submitRequested'),
    ]),
  ).not.toContain(marker);
});

it('L16 AC 28: any edit revokes the precise waiver and a rejected destination needs another decision', async () => {
  const harness = postgresHarness();
  const start = vi
    .spyOn(harness.client.integrations, 'startConnect')
    .mockRejectedValueOnce(new KodaError('rpc.invalid_input'));
  const user = await open();
  edit(secret(), uri);
  await weaken(user, /require/);
  const host = screen.getByLabelText('Database host');
  const port = screen.getByLabelText('Port');
  const consent = () => screen.getByRole('checkbox');
  edit(host, uri);
  edit(port, '5433');
  expect(consent()).toBeDisabled();
  expect(document.body.textContent).not.toContain(marker);
  edit(host, 'db.example.test');
  for (const value of ['0', '65536', '2.5', '']) {
    edit(port, value);
    expect(consent()).toBeDisabled();
  }
  edit(port, '5433');
  expect(submit()).toBeDisabled();
  expect(consent()).toHaveAccessibleName(/db.example.test.*5433/);
  for (const [node, value] of [
    [host, 'other.test'],
    [port, '5434'],
    [timeout(), '1'],
    [secret(), uri + '2'],
  ] as const) {
    await user.click(consent());
    expect(submit()).toBeEnabled();
    edit(node, value);
    expect(consent()).not.toBeChecked();
    expect(submit()).toBeDisabled();
  }
  await user.click(consent());
  await weaken(user, /disable/);
  expect(consent()).not.toBeChecked();
  edit(screen.getByLabelText('Database host'), 'other.test');
  edit(screen.getByLabelText('Port'), '5434');
  await user.click(consent());
  await user.click(submit());
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Check the connection string, TLS mode, host and port',
  );
  expect(start.mock.calls[0]?.[0].input?.postgres).toEqual({
    tls: 'disable',
    timeoutSeconds: 1,
    risk: { tls: 'disable', host: 'other.test', port: 5434 },
  });
  expect(consent()).not.toBeChecked();
  expect(submit()).toBeDisabled();
  expect(document.body.textContent).not.toContain(marker);
});

it('L16 AC 4, 38: reconnect keeps the account timeout, never the prior TLS exception or a cancelled draft', async () => {
  const harness = postgresHarness();
  const entry = harness.core.state.connections.entry('postgres');
  entry.view.accounts = ['one', 'two'].map((name, index) =>
    testAccount(name, {
      method: 'connection-string',
      isDefault: index === 0,
      postgres: { tls: 'disable', timeoutSeconds: 22 + index, roleCanWrite: null },
    }),
  );
  const reconnect = (name: string) =>
    useIntegrations
      .getState()
      .openConnect('postgres', { kind: 'reconnect', accountId: fixtureId('acc', name) });
  reconnect('one');
  const user = await open();
  expect(timeout()).toHaveValue(22);
  expect(screen.queryByText('The sign-in expired')).toBeNull();
  expect(screen.getByRole('combobox')).toHaveTextContent('verify-full');
  edit(secret(), uri);
  await weaken(user, /disable/);
  edit(screen.getByLabelText('Database host'), 'db.example.test');
  edit(screen.getByLabelText('Port'), '5433');
  await user.click(screen.getByRole('checkbox'));
  await act(async () => reconnect('two'));
  expect(await screen.findByRole('spinbutton')).toHaveValue(23);
  expect(secret()).toHaveValue('');
  expect(screen.queryByRole('checkbox')).toBeNull();
  await user.keyboard('{Escape}');
  await waitFor(() => expect(useIntegrations.getState().connectId).toBeNull());
  await act(async () => reconnect('one'));
  expect(await screen.findByRole('combobox')).toHaveTextContent('verify-full');
  expect(harness.callsTo('secrets.createForm')).toHaveLength(0);
});

it('L30 AC 15: losing Core access clears the private field and disables all dispatch', async () => {
  const harness = postgresHarness();
  await open();
  const input = secret();
  edit(input, uri);
  await act(async () => harness.layer.connection.setState('reconnecting'));
  expect(screen.getByText('Reconnecting to Koda…')).toBeVisible();
  expect(input.isConnected).toBe(false);
  expect(screen.queryByRole('button', { name: /Continue with/ })).toBeNull();
  expect(harness.callsTo('secrets.createForm')).toHaveLength(0);
  await act(async () => harness.layer.connection.setState('ready'));
  expect(secret()).toHaveValue('');
});

it('L16 AC 28: requires a separate named consent in Portuguese, and cancellation does not dispatch', async () => {
  const harness = postgresHarness({}, 'pt-BR');
  render(<ConnectDialog />);
  const user = userEvent.setup();
  const tls = await screen.findByRole('combobox', { name: 'Segurança da conexão' });
  tls.focus();
  await user.keyboard('{Enter}');
  await user.click(await screen.findByRole('option', { name: /require/ }));
  edit(screen.getByLabelText('Servidor do banco de dados'), 'db.example.test');
  edit(screen.getByLabelText('Porta'), '5433');
  expect(screen.getByRole('checkbox', { name: /db.example.test.*5433/ })).not.toBeChecked();
  expect(screen.getByText(/certificado do servidor/)).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Fechar' }));
  expect(harness.callsTo('secrets.createForm')).toHaveLength(0);
});

it('L30 AC 15: an older Core without private submission never exposes credential controls', async () => {
  const harness = postgresHarness();
  await open();
  const capabilities = new Set(harness.layer.connection.current.capabilities);
  capabilities.delete('secrets.submitRequested');
  await act(async () => harness.layer.connection.update({ capabilities }));
  expect(document.querySelector('input[type=password]')).toBeNull();
  expect(screen.queryByRole('button', { name: /Continue with Postgres/ })).toBeNull();
  expect(harness.callsTo('secrets.createForm')).toHaveLength(0);
});
