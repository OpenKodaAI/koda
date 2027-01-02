import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { KodaError } from '@koda/contracts/errors';
import { NotificationsSection } from '../sections/NotificationsSection';
import { setupSection } from '../sections/settings-test';
import en from '../i18n/en.json';
import pt from '../i18n/pt-BR.json';
import { permissionRows } from './OsPermissionRow';
import { PermissionsSection } from './PermissionsSection';

type Setup = Awaited<ReturnType<typeof setupSection>>;
const platformOf = (h: Setup) => h.core.state.computer.platform;
const rowOf = (h: { container: HTMLElement }, kind: keyof typeof permissionRows) => {
  const row = h.container.querySelector<HTMLElement>(`[data-setting="${permissionRows[kind]}"]`);
  if (!row) throw new Error(`no row for ${kind}`);
  return within(row);
};
const asked = (h: Setup) =>
  h.callsTo('system.permissions.request').map(({ input }) => (input as { kind: string }).kind);

it('docs/spec/16 §2: shows every permission in one place, with its reason, its state and one button', async () => {
  const h = await setupSection();
  const view = h.show(<PermissionsSection />);
  await screen.findByRole('heading', { name: 'System permissions' });
  for (const kind of Object.keys(permissionRows) as (keyof typeof permissionRows)[]) {
    const row = rowOf(view, kind);
    const words = en.rows[permissionRows[kind]];
    expect(row.getByText(words.label)).toBeVisible();
    expect(row.getByText(words.description)).toBeVisible();
    expect(row.queryAllByRole('button').length).toBeLessThanOrEqual(1);
  }
  expect(screen.getByText(/neither Full Disk Access nor Input Monitoring/)).toBeVisible();
});

it('the microphone is there to find, and its button asks the system', async () => {
  const h = await setupSection();
  const view = h.show(<PermissionsSection />);
  fireEvent.click(await screen.findByRole('button', { name: 'Allow: Microphone' }));
  const row = rowOf(view, 'microphone');
  await row.findByText('Allowed');
  expect(asked(h)).toEqual(['microphone']);
  // What is there needs no click and no advice.
  expect(row.queryByRole('button')).toBeNull();
  expect(row.queryByText(en.permissions.said.asked)).toBeNull();
});

it('L23 §9: each state has its word and its button', async () => {
  const h = await setupSection();
  const view = h.show(<PermissionsSection />);
  await screen.findByRole('button', { name: 'Allow: Accessibility' });
  const row = rowOf(view, 'accessibility');
  act(() => platformOf(h).setPermission('loginItem', 'needs-restart'));
  expect(await screen.findByRole('button', { name: 'Restart Koda: Login item' })).toBeVisible();
  act(() => {
    platformOf(h).permit('accessibility', 'stale');
    h.core.state.kernel.change('app', null);
  });
  expect(await row.findByText('Not working')).toBeVisible();
  expect(row.getByText(/An older Koda is still in the list/)).toBeVisible();
  expect(row.getByRole('button', { name: 'Repair: Accessibility' })).toBeVisible();
  act(() => {
    platformOf(h).permit('accessibility', 'restricted');
    h.core.state.kernel.change('app', null);
  });
  expect(await row.findByText('Blocked on this computer')).toBeVisible();
  expect(row.queryByRole('button')).toBeNull();
});

it('says what happens after the click, for everybody to hear', async () => {
  const h = await setupSection();
  const request = vi.spyOn(h.core.client.system.permissions, 'request');
  const view = h.show(<PermissionsSection />);
  const press = async (name: string, outcome: 'asked' | 'guided' | 'opened' | 'unavailable') => {
    request.mockResolvedValueOnce({ value: { outcome }, changeSeq: 0 });
    fireEvent.click(await screen.findByRole('button', { name }));
  };
  await press('Check: Local network', 'asked');
  const network = rowOf(view, 'localNetwork');
  expect(await network.findByText(/press the button again to see the switch/)).toBeVisible();
  expect(network.getByRole('status')).toHaveTextContent('choose Allow');
  await press('Check: Local network', 'guided');
  expect(await network.findByText(/Koda waits beside System Settings/)).toBeVisible();
  // Back in Koda nobody waits there any more.
  act(() => void window.dispatchEvent(new Event('focus')));
  expect(network.queryByText(/Koda waits/)).toBeNull();
  await press('Allow: Accessibility', 'unavailable');
  expect(await rowOf(view, 'accessibility').findByText(/did not open/)).toBeVisible();
  request.mockRejectedValueOnce(new KodaError('core.host_timeout'));
  fireEvent.click(screen.getByRole('button', { name: 'Allow: Microphone' }));
  expect(await rowOf(view, 'microphone').findByText(/did not open/)).toBeVisible();
});

it('tests the notifications, whose state no system tells', async () => {
  const h = await setupSection();
  const view = h.show(<PermissionsSection />);
  fireEvent.click(await screen.findByRole('button', { name: 'Send a test: Notifications' }));
  await waitFor(() => expect(h.callsTo('notifications.test')).toHaveLength(1));
  expect(asked(h)).toEqual([]);
  expect(rowOf(view, 'notifications').getByText('Unknown')).toBeVisible();
});

it('looks again when the person comes back from the settings of the system', async () => {
  const h = await setupSection();
  const view = h.show(<PermissionsSection />);
  const row = await waitFor(() => rowOf(view, 'files'));
  const list = vi.spyOn(h.core.client.system.permissions, 'list');
  list.mockResolvedValue({ items: [{ kind: 'files', state: 'granted' }] });
  act(() => void window.dispatchEvent(new Event('focus')));
  expect(await row.findByText('Allowed')).toBeVisible();
});

it('shows nothing where the system asks for nothing, and nothing on a phone', async () => {
  const h = await setupSection();
  platformOf(h).support = 'unavailable';
  const { container } = h.show(<PermissionsSection />);
  await waitFor(() => expect(h.callsTo('system.permissions.list')).toHaveLength(1));
  await waitFor(() => expect(container).toBeEmptyDOMElement());
  const phone = await setupSection({ target: 'pwa' });
  expect(phone.show(<PermissionsSection />).container).toBeEmptyDOMElement();
  expect(phone.callsTo('system.permissions.list')).toEqual([]);
});

it('R5664: the notice about refused notifications has the button too', async () => {
  const h = await setupSection();
  vi.spyOn(h.core.client.notifications, 'status').mockResolvedValue({ blocked: true });
  h.show(<NotificationsSection />);
  fireEvent.click(await screen.findByRole('button', { name: 'Allow' }));
  await waitFor(() => expect(asked(h)).toEqual(['notifications']));
});

it('names nothing that Koda does not need, in both languages', () => {
  for (const words of [en, pt])
    expect(
      Object.keys(words.rows)
        .filter((id) => id.startsWith('permission'))
        .sort(),
    ).toEqual(['permissionMode', ...Object.values(permissionRows)].sort());
});
