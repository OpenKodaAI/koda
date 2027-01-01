import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { hostsFeature } from '@/features/hosts';
import { setDataLayerForTests } from '@/services/data/runtime';
import { fixtureId } from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { advance, mountFixedBar, openSystem } from './status-test-kit';

initI18n({ statusbar: { en, 'pt-BR': ptBR }, hosts: hostsFeature.locales }, 'en');
beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
afterEach(() => {
  setDataLayerForTests(undefined);
  vi.useRealTimers();
});
const open = async (name: RegExp) => {
  await openSystem();
  fireEvent.click(await screen.findByRole('button', { name }));
  await advance(300);
  return within(screen.getByRole('dialog'));
};

it('lists the hosts with their real state, and when an offline one was last seen', async () => {
  await mountFixedBar({ hostsOnline: 2, hostsTotal: 4 });
  const popover = await open(/hosts/i);
  expect(await popover.findByText('mac-mini')).toBeVisible();
  expect(popover.getByText('online')).toBeVisible();
  expect(popover.getByText('blocked')).toBeVisible();
  expect(popover.getAllByText(/^Last seen/)).toHaveLength(2);
  expect(popover.getByRole('button', { name: 'Manage hosts' })).toBeVisible();
});

it('names the host of a port that is not on this computer', async () => {
  await mountFixedBar({
    ports: [{ port: 5_173, label: 'web', pid: null, hostId: fixtureId('hst', 'mac-mini') }],
  });
  const popover = await open(/^1 port/);
  expect(await popover.findByText('mac-mini:5173')).toBeVisible();
});

const remote = { enabled: true, devicesConnected: 1, state: 'listening' as const };

it('shows remote access only while it is on, and says when it does not work', async () => {
  const bar = await mountFixedBar({ remote: { ...remote, enabled: false, state: 'off' } });
  await openSystem();
  expect(screen.queryByRole('button', { name: /device/ })).toBeNull();
  await bar.patch({ remote });
  await waitFor(() => expect(screen.getByRole('button', { name: /1 device/ })).toBeVisible());
  await bar.patch({ remote: { ...remote, devicesConnected: 0, state: 'error' } });
  fireEvent.click(await screen.findByRole('button', { name: /0 devices/ }));
  await advance(300);
  const popover = within(screen.getByRole('dialog'));
  expect(popover.getAllByText('Remote access does not work now.').at(-1)).toBeVisible();
  expect(await popover.findByText('iPhone 17')).toBeVisible();
});

it('L22 AC 32: a host whose share is used up says so, and leads to where it is raised', async () => {
  const hostId = fixtureId('hst', 'mac-mini') as `hst_${string}`;
  const own = { hostId, name: 'mac-mini', installed: 2, lastSyncAt: null, leaseEndsAt: null };
  const bar = await mountFixedBar({
    autonomousHosts: [{ ...own, state: 'running-on-its-own' }],
  });
  const popover = await open(/hosts/i);
  expect(await popover.findByText(/^Runs 2 automations on its own/)).toBeVisible();
  expect(popover.queryByRole('button', { name: /^Raise/ })).toBeNull();
  await bar.patch({ autonomousHosts: [{ ...own, state: 'paused-envelope' }] });
  await advance(300);
  expect(popover.getByText('Paused: autonomy budget used up')).toBeVisible();
  expect(popover.queryByText(/^Runs 2 automations/)).toBeNull();
  fireEvent.click(popover.getByRole('button', { name: 'Raise the autonomy budget of mac-mini' }));
  await advance(300);
  expect(screen.getByTestId('path')).toHaveTextContent('/settings/hosts');
});
