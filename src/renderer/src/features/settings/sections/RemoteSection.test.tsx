import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { wrapClient } from '@/services/data/test-harness';
import { useSettingsStore } from '../lib/settings-store';
import { RemoteSection } from './RemoteSection';
import { setupSection } from './settings-test';

const SLOW = { timeout: 7_000 };

async function show(locale: 'en' | 'pt-BR' = 'en') {
  Element.prototype.scrollIntoView ??= vi.fn();
  const h = await setupSection({}, locale);
  h.show(<RemoteSection />);
  await screen.findByRole('switch', {
    name: locale === 'en' ? 'Allow remote access' : 'Permitir acesso remoto',
  });
  return h;
}
const allow = () => fireEvent.click(screen.getByRole('switch', { name: 'Allow remote access' }));
const via = (name: RegExp) => fireEvent.click(screen.getByRole('radio', { name }));

it('shows no address while it is off, and the ones of the Core once it listens', async () => {
  await show();
  expect(screen.getByText('Off. No device can connect.')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Pair a device' })).toBeDisabled();
  allow();
  expect(await screen.findByText('http://localhost:7319')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Pair a device' })).toBeEnabled();
});

it('L24 §5.11: asks about sleep only when Koda does not keep the computer awake anyway', async () => {
  await show();
  const own = () => screen.queryByRole('switch', { name: 'Keep this computer awake' });
  expect(own()).toBeNull();
  act(() => useSettingsStore.setState({ keepAwake: false }));
  expect(own()).not.toBeChecked();
  expect(screen.getByText(/only while this computer is awake/)).toBeVisible();
  act(() => useSettingsStore.setState({ keepAwake: true }));
  expect(own()).toBeNull();
});

it('asks for the address of a tunnel first and sends both together, with the risk', async () => {
  const h = await show();
  via(/^Tunnel/);
  expect(await screen.findByText(/Enter the public address/)).toBeVisible();
  expect(screen.getByRole('note')).toHaveTextContent('Whoever serves this address also serves');
  expect(h.callsTo('remote.configure')).toHaveLength(0);
  const field = screen.getByLabelText('Public address');
  const form = within(field.closest('form') as HTMLElement);
  fireEvent.change(field, { target: { value: 'http://koda.example.com' } });
  fireEvent.click(form.getByRole('button'));
  expect(await screen.findByText(/starts with https/)).toBeVisible();
  expect(h.callsTo('remote.configure')).toHaveLength(0);
  fireEvent.change(field, { target: { value: 'https://koda.example.com' } });
  fireEvent.click(form.getByRole('button'));
  await waitFor(() =>
    expect(h.callsTo('remote.configure').map(({ input }) => input)).toEqual([
      expect.objectContaining({ publicOrigin: 'https://koda.example.com', reach: 'tunnel' }),
    ]),
  );
});

it('gives the command of a relay with the room of this computer, and says why a relay refuses', async () => {
  await show();
  via(/^Relay/);
  const save = (url: string) => {
    const field = screen.getByLabelText('Relay URL');
    fireEvent.change(field, { target: { value: url } });
    fireEvent.click(within(field.closest('form') as HTMLElement).getByRole('button'));
  };
  save('https://closed.example.com');
  expect(await screen.findByText(/^koda-relay --room [\w-]{43} /)).toBeVisible();
  allow();
  expect(await screen.findByText(/does not accept this computer/)).toBeVisible();
  expect(screen.getByRole('switch', { name: 'Allow remote access' })).not.toBeChecked();
});

it('shows the fingerprint of the local network only when there is a certificate', async () => {
  await show();
  via(/^Local network/);
  expect(await screen.findByText(/makes the certificate when/)).toBeVisible();
  allow();
  expect(await screen.findByText(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/)).toBeVisible();
});

it('pairs a device: code, digits, scopes and lifetime, then Allow', async () => {
  const h = await show();
  via(/^Tailscale/);
  await waitFor(() => expect(h.callsTo('remote.configure')).toHaveLength(1));
  allow();
  fireEvent.click(
    await waitFor(() => {
      const button = screen.getByRole('button', { name: 'Pair a device' });
      expect(button).toBeEnabled();
      return button;
    }),
  );
  expect(await screen.findByRole('img', { name: 'QR code to pair a device' })).toBeVisible();
  expect(screen.getByText(/^Expires in/)).toBeVisible();
  const ask = within(await screen.findByRole('dialog', { name: 'Is this your device?' }, SLOW));
  expect(ask.getByText('418 207')).toBeVisible();
  expect(ask.getByRole('checkbox', { name: /^Read/ })).toBeDisabled();
  expect(ask.getByRole('checkbox', { name: /^Chat/ })).toBeChecked();
  for (const name of [/^Approve/, /^Manage/, /^Watch/])
    expect(ask.getByRole('checkbox', { name })).not.toBeChecked();
  fireEvent.click(ask.getByRole('checkbox', { name: /^Approve/ }));
  fireEvent.click(ask.getByRole('button', { name: 'Allow' }));
  expect(await screen.findByRole('listitem', { name: 'Pixel 11' })).toBeVisible();
  expect(h.callsTo('remote.pairing.approve')[0]?.input).toMatchObject({
    sasConfirmed: true,
    scopes: ['read', 'chat', 'approve'],
    expiresInDays: null,
  });
}, 60_000);

it('L24 AC 41: says what is missing in Tailscale with its page, and follows when it is done', async () => {
  const h = await show();
  const port = (value: number) => act(() => h.client.remote.configure({ port: value }));
  await port(8_082);
  via(/^Tailscale/);
  await waitFor(() => expect(h.callsTo('remote.configure')).not.toHaveLength(0));
  allow();
  expect(await screen.findByText(/has no HTTPS certificates yet/)).toBeVisible();
  // The switch stays on, because the rest happens outside of Koda.
  expect(screen.getByRole('switch', { name: 'Allow remote access' })).toBeChecked();
  expect(screen.getByText(/looks again by itself/)).toBeVisible();
  expect(screen.getByRole('link', { name: 'Turn on HTTPS' })).toHaveAttribute(
    'href',
    'https://login.tailscale.com/f/serve?node=demo',
  );
  await port(8_081);
  expect(await screen.findByText(/is not installed on this computer/)).toBeVisible();
  expect(screen.getByRole('link', { name: 'Get Tailscale' })).toHaveAttribute(
    'href',
    'https://tailscale.com/download',
  );
  await port(7_319);
  expect(await screen.findByText('https://this-mac.tail-demo.ts.net')).toBeVisible();
  expect(screen.queryByText(/is not installed/)).toBeNull();
  expect(screen.getByText(/first connection can take a minute/)).toBeVisible();
});

it('ends the code when the dialog closes', async () => {
  const h = await show();
  allow();
  await screen.findByText('http://localhost:7319');
  fireEvent.click(screen.getByRole('button', { name: 'Pair a device' }));
  await screen.findByRole('img', { name: 'QR code to pair a device' });
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(h.callsTo('remote.pairing.reject')).toHaveLength(1));
});

it('marks a device that expired and one whose address is gone', async () => {
  await show();
  const tablet = within(await screen.findByRole('listitem', { name: 'Galaxy Tab' }));
  expect(tablet.getByText('Expired')).toBeVisible();
  const phone = within(screen.getByRole('listitem', { name: 'iPhone 17' }));
  expect(phone.getByText('Confirms with biometrics')).toBeVisible();
  allow();
  expect(await phone.findByText(/Pair this device again/)).toBeVisible();
});

it('manages a device: confirm on it, test its notifications, clear its biometrics and revoke it', async () => {
  const h = await show();
  await screen.findByRole('listitem', { name: 'iPhone 17' });
  const menu = async (item: string, role = 'menuitem') => {
    // A switch of the menu leaves it open.
    if (!screen.queryByRole('menu'))
      fireEvent.keyDown(screen.getByRole('button', { name: 'More actions for iPhone 17' }), {
        key: 'Enter',
      });
    fireEvent.click(await screen.findByRole(role, { name: item }));
  };
  await menu('Confirm on device', 'menuitemcheckbox');
  await waitFor(() =>
    expect(h.callsTo('remote.devices.update')[0]?.input).toMatchObject({ confirmOnDevice: false }),
  );
  await menu('Send test notification');
  await waitFor(() => expect(h.callsTo('remote.push.test')).toHaveLength(1));
  await menu('Clear biometrics');
  const clear = within(await screen.findByRole('dialog'));
  fireEvent.click(clear.getByRole('button', { name: 'Clear biometrics' }));
  await waitFor(() => expect(h.callsTo('remote.devices.clearWebauthn')).toHaveLength(1));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await menu('Revoke access');
  const revoke = within(await screen.findByRole('dialog', { name: 'Revoke iPhone 17?' }));
  fireEvent.click(revoke.getByRole('button', { name: 'Revoke access' }));
  const row = within(await screen.findByRole('listitem', { name: 'iPhone 17' }));
  expect(await row.findByText('Revoked')).toBeVisible();
});

it('speaks Portuguese', async () => {
  await show('pt-BR');
  expect(screen.getByText('Desligado. Nenhum dispositivo pode conectar.')).toBeVisible();
});

it('R5448: a right that another window took from a device does not come back', async () => {
  const h = await show();
  await screen.findByRole('listitem', { name: 'iPhone 17' });
  const { devices } = h.core.client.remote;
  const phone = async () => (await devices.list({})).find(({ name }) => name === 'iPhone 17');
  const before = await phone();
  if (!before?.scopes.includes('approve')) throw new Error('Missing fixture');
  fireEvent.keyDown(screen.getByRole('button', { name: 'More actions for iPhone 17' }), {
    key: 'Enter',
  });
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Change access' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Access of iPhone 17' }));
  const boxes = dialog.getAllByRole('checkbox');
  const free = boxes.find((box) => box.getAttribute('aria-checked') === 'false');
  if (!free) throw new Error('Missing fixture');
  fireEvent.click(free);
  await act(async () => {
    const scopes = before.scopes.filter((scope) => scope !== 'approve');
    await devices.update({ id: before.id, scopes, idempotencyKey: crypto.randomUUID() });
  });
  await waitFor(() => {
    const list = h.layer.cache.entry('remote.devices.list', {}).data as { id: string }[];
    expect(list.find(({ id }) => id === before.id)).toMatchObject({ scopes: ['read', 'chat'] });
  });
  fireEvent.click(dialog.getByRole('button', { name: 'Save access' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  const after = (await phone())?.scopes;
  expect(after).not.toContain('approve');
  expect(after).toHaveLength(before.scopes.length);
});

it('L24 §6: offers another try after it could not start or its certificate ran out', async () => {
  Element.prototype.scrollIntoView ??= vi.fn();
  const h = await setupSection({
    client: (core) =>
      wrapClient(core.client, (path, call) =>
        path === 'remote.status'
          ? async (input, options) => ({
              ...((await call(input, options)) as object),
              ...{ enabled: true, state: 'error', error: { key: 'remote.port_in_use', params: { port: 7319 } } }, // prettier-ignore
            })
          : call,
      ),
  });
  h.show(<RemoteSection />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Another program uses this port');
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(h.callsTo('remote.enable')).toHaveLength(1));
});
