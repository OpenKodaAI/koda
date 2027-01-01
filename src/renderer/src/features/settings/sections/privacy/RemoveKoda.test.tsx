import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { KodaError } from '@koda/contracts/errors';
import { expect, it } from 'vitest';
import type { OutputOf } from '@/services';
import { wrapClient } from '@/services/data/test-harness';
import { setupSection } from '../settings-test';
import { RemoveKoda } from './RemoveKoda';

type Steps = OutputOf<'app.prepareRemoval'>['value']['steps'];
const ok = (...keys: Steps[number]['key'][]): Steps => keys.map((key) => ({ key, ok: true }));

async function open(answer: Steps | KodaError, hosts: 'none' | 'mac-mini' = 'none') {
  const inputs: unknown[] = [];
  const h = await setupSection({
    client: ({ client }) =>
      wrapClient(client, (path, call) => async (input, options) => {
        if (path !== 'app.prepareRemoval') return call(input, options);
        inputs.push(input);
        if (answer instanceof KodaError) throw answer;
        return { value: { steps: answer }, changeSeq: 1 };
      }),
  });
  const { rows } = h.core.state.hosts;
  for (const host of rows.values()) {
    if (host.kind === 'local') continue;
    if (host.name !== hosts) rows.delete(host.id);
    host.link.state = 'idle';
    host.address = 'nowhere.example.com';
    host.cleanupPending = true;
  }
  h.show(<RemoveKoda />);
  fireEvent.click(screen.getByRole('button', { name: 'Remove Koda' }));
  const dialog = within(await screen.findByRole('dialog'));
  const asked = () => inputs;
  return { dialog, asked };
}

it('L29 AC 20: keeps the data unless it is ticked, and says what is left to do', async () => {
  const { dialog, asked } = await open(ok('wake-timers', 'login-item'));
  expect(dialog.getByRole('checkbox', { name: 'Also delete my Koda data' })).not.toBeChecked();
  expect(dialog.queryByRole('checkbox', { name: /from these hosts/ })).toBeNull();
  fireEvent.click(dialog.getByRole('button', { name: 'Continue' }));
  expect(await screen.findByText('Now quit Koda and delete the app.')).toBeVisible();
  expect(asked()).toMatchObject([{ wipeData: false, forgetHosts: false }]);
  expect(screen.getAllByRole('listitem').map((row) => row.textContent)).toEqual([
    'Koda no longer wakes this computer.',
    'Koda no longer opens when you sign in.',
  ]);
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
});

it('L29 AC 20: deletes the data only after the typed word', async () => {
  const { dialog, asked } = await open(ok('wake-timers', 'login-item', 'secrets', 'data'));
  fireEvent.click(dialog.getByRole('checkbox', { name: 'Also delete my Koda data' }));
  const start = dialog.getByRole('button', { name: 'Continue' });
  expect(start).toBeDisabled();
  fireEvent.change(dialog.getByRole('textbox'), { target: { value: 'DELETE' } });
  await waitFor(() => expect(start).toBeEnabled());
  fireEvent.click(start);
  expect(await screen.findByText(/starts again without your data/)).toBeVisible();
  expect(asked()).toMatchObject([{ wipeData: true, forgetHosts: false }]);
});

it('L29 §5.11: tells the step that failed, and tries again', async () => {
  const { dialog, asked } = await open([
    ...ok('wake-timers', 'login-item'),
    ...(['secrets', 'data'] as const).map((key) => ({ key, ok: false })),
  ]);
  fireEvent.click(dialog.getByRole('button', { name: 'Continue' }));
  expect(await screen.findByText(/so your data was kept/)).toBeVisible();
  expect(screen.queryByText('Now quit Koda and delete the app.')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(asked()).toHaveLength(2));
});

it('L29 §5.11: lists the hosts with what is owed to each, and offers to clean them first', async () => {
  const { dialog, asked } = await open(ok('wake-timers', 'login-item', 'hosts'), 'mac-mini');
  const hosts = within(await dialog.findByRole('region', { name: 'Koda on your hosts' }));
  expect(hosts.getByText(/Koda is also on mac-mini/)).toBeVisible();
  const row = within(await hosts.findByRole('listitem', { name: 'mac-mini' }));
  expect(row.getByRole('button', { name: 'Give up mac-mini' })).toBeVisible();
  const forget = hosts.getByRole('checkbox', { name: 'Remove Koda from these hosts first' });
  expect(forget).not.toBeChecked();
  // The data is what remembers them, so a wipe takes them with it.
  const wipe = dialog.getByRole('checkbox', { name: 'Also delete my Koda data' });
  fireEvent.click(wipe);
  expect(forget).toBeChecked();
  expect(forget).toBeDisabled();
  expect(await dialog.findByRole('region', { name: 'Hosts that do not answer' })).toBeVisible();
  fireEvent.click(wipe);
  fireEvent.click(forget);
  fireEvent.click(dialog.getByRole('button', { name: 'Continue' }));
  expect(await screen.findByText('Koda is gone from your hosts.')).toBeVisible();
  expect(asked()).toMatchObject([{ wipeData: false, forgetHosts: true }]);
});

it('L29 §3: says that agents work, and nothing after a no in the window of the system', async () => {
  const working = await open(new KodaError('app.runs_active', { params: { count: 1 } }));
  fireEvent.click(working.dialog.getByRole('button', { name: 'Continue' }));
  expect(await working.dialog.findByRole('alert')).toHaveTextContent('Agents are still working.');
});

it('L29 §5.11: a no in the window of the system leaves the dialog as it was', async () => {
  const { dialog, asked } = await open(new KodaError('rpc.cancelled'));
  fireEvent.click(dialog.getByRole('button', { name: 'Continue' }));
  await waitFor(() => expect(asked()).toHaveLength(1));
  await waitFor(() => expect(dialog.getByRole('button', { name: 'Continue' })).toBeEnabled());
  expect(dialog.queryByRole('alert')).toBeNull();
});
