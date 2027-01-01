import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { wrapClient } from '@/services/data/test-harness';
import { KodaError } from '@/services/integrations';
import { useIntegrations } from '../store';
import { ConnectDialog } from './ConnectDialog';
import { postgresHarness, testAccount } from './connection-test';

async function completion(reconnect = false) {
  const account = testAccount('database', {
    name: 'Reports',
    handle: 'db.example.test:5433',
    method: 'connection-string',
    postgres: {
      tls: reconnect ? 'verify-full' : 'require',
      timeoutSeconds: 11,
      roleCanWrite: null,
    },
  });
  const accountId = account.id;
  async function* completed() {
    yield { type: 'items', items: [{ state: 'completed', accountId }], cursor: 1 };
  }
  const harness = postgresHarness({
    client: (core) =>
      wrapClient(core.client, (path, call) =>
        path === 'integrations.connectFlow' ? async () => completed() : call,
      ),
  });
  const api = harness.client.integrations;
  const { view } = harness.core.state.connections.entry('postgres');
  if (reconnect) {
    view.accounts = [
      { ...account, postgres: { tls: 'disable', timeoutSeconds: 17, roleCanWrite: true } },
    ];
    useIntegrations.getState().openConnect('postgres', { kind: 'reconnect', accountId });
  }
  const start = vi.spyOn(api, 'startConnect').mockImplementationOnce(async () => {
    view.accounts = [account];
    return { value: { flowId: 'fixture-flow' }, changeSeq: 0 };
  });
  render(<ConnectDialog />);
  fireEvent.input(await screen.findByLabelText('Database connection string'), {
    target: { value: 'postgresql://reader@db.example.test:5433/demo' },
  });
  return { start, api, user: userEvent.setup(), accountId };
}

it('L16 AC 28: keeps the exact confirmed mode on a successful flow and reports the refreshed account', async () => {
  const { user, start } = await completion();
  screen.getByRole('combobox').focus();
  await user.keyboard('{Enter}');
  await user.click(await screen.findByRole('option', { name: /require/ }));
  await user.type(screen.getByLabelText('Database host'), 'db.example.test');
  await user.type(screen.getByLabelText('Port'), '5433');
  await user.click(screen.getByRole('checkbox'));
  await user.click(screen.getByRole('button', { name: 'Continue with Postgres' }));
  expect(await screen.findByText('Role write access unknown')).toBeVisible();
  expect(screen.getByText('Timeout 11 s')).toBeVisible();
  expect(screen.getByText(/Reports · db.example.test:5433/)).toBeVisible();
  expect(start.mock.calls[0]?.[0].input?.postgres).toEqual({
    tls: 'require',
    timeoutSeconds: 30,
    risk: { tls: 'require', host: 'db.example.test', port: 5433 },
  });
});

it('L16 AC 4, 28: a failed refresh cannot present the old transport as a new observation', async () => {
  const { user, api, start, accountId } = await completion(true);
  const list = vi.spyOn(api, 'list').mockRejectedValue(new KodaError('rpc.forbidden'));
  await user.click(screen.getByRole('button', { name: 'Reconnect' }));
  const retry = await screen.findByRole('button', { name: 'Retry' });
  expect(screen.queryByText('Role can write')).toBeNull();
  expect(screen.queryByText(/No TLS/)).toBeNull();
  expect(screen.getByRole('button', { name: 'Done' })).toBeDisabled();
  list.mockRestore();
  await user.click(retry);
  expect(await screen.findByText('Role write access unknown')).toBeVisible();
  expect(screen.getByText(/verify-full/)).toBeVisible();
  expect(start).toHaveBeenCalledOnce();
  expect(start.mock.calls[0]?.[0]).toMatchObject({
    mode: { kind: 'reconnect', accountId },
    input: { postgres: { tls: 'verify-full', timeoutSeconds: 17 } },
  });
});
