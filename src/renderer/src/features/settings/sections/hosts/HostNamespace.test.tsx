import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { expect, it, vi } from 'vitest';
import type { HarnessOptions } from '@/services/data/test-harness';
import { fixtureId } from '@/services/data/test-harness';
import { HostsSection } from '../HostsSection';
import { setupSection } from '../settings-test';

const id = fixtureId('hst', 'mac-mini') as `hst_${string}`;

/** A second computer with a restored copy has the host: the link says so (L24b §5.22). */
async function show(options: HarnessOptions = {}) {
  Element.prototype.scrollIntoView ??= vi.fn();
  const h = await setupSection(options);
  const host = h.core.state.hosts.get(id);
  host.core.error = 'host.link_busy';
  host.runs = 0;
  h.show(
    <MemoryRouter>
      <HostsSection />
    </MemoryRouter>,
  );
  return { h, host, row: within(await screen.findByRole('listitem', { name: 'mac-mini' })) };
}

it('L24b §5.22: a host in use by another copy gets a new namespace, after what stays there is said', async () => {
  const { h, host, row } = await show();
  expect(await row.findByText(/Another computer is using this host/)).toBeVisible();
  fireEvent.click(row.getByRole('button', { name: 'Use a new namespace' }));
  const dialog = within(screen.getByRole('dialog', { name: /new namespace on mac-mini/ }));
  expect(dialog.getByText(/stay there for the other copy of Koda/)).toBeVisible();
  expect(h.callsTo('hosts.update')).toHaveLength(0);
  fireEvent.click(dialog.getByRole('button', { name: 'Use a new namespace' }));
  await waitFor(() => expect(row.queryByText(/Another computer is using/)).toBeNull());
  expect(h.callsTo('hosts.update').at(-1)?.input).toMatchObject({
    id,
    patch: {},
    resetNamespace: true,
  });
  expect(host.core).toEqual({ state: 'none' });
});

it('L24b §5.22: the namespace stays while this copy has work on the host', async () => {
  const { h, host, row } = await show();
  host.runs = 1;
  fireEvent.click(await row.findByRole('button', { name: 'Use a new namespace' }));
  const dialog = within(screen.getByRole('dialog'));
  fireEvent.click(dialog.getByRole('button', { name: 'Use a new namespace' }));
  await waitFor(() => expect(h.callsTo('hosts.update')).toHaveLength(1));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(host.core.state).toBe('installed');
  expect(row.getByText(/Another computer is using/)).toBeVisible();
});

it('L24b §7: a phone sees that another computer uses the host, and no way to change it', async () => {
  const { row } = await show({ target: 'pwa' });
  expect(await row.findByText(/Another computer is using this host/)).toBeVisible();
  expect(row.queryByRole('button', { name: 'Use a new namespace' })).toBeNull();
});
