import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { HostOwedView } from '@/services';
import { DeleteAllData } from '../DeleteAllData';
import { setupSection } from '../settings-test';
import { owedText } from './owed-text';

const open = async (offline: string[], params = 'live=off') => {
  const h = await setupSection({ params });
  for (const host of h.core.state.hosts.rows.values()) {
    if (host.kind === 'local') continue;
    host.link.state = 'idle';
    if (host.name === 'win-build') h.core.state.hosts.rows.delete(host.id);
    if (offline.includes(host.name)) host.address = 'nowhere.example.com';
  }
  h.show(<DeleteAllData />);
  fireEvent.click(screen.getByRole('button', { name: 'Delete all data' }));
  const dialog = within(await screen.findByRole('dialog'));
  fireEvent.change(dialog.getByRole('textbox'), { target: { value: 'DELETE' } });
  const submit = dialog.getByRole('button', { name: 'Delete all data' });
  return { h, dialog, submit };
};

it('says before the wipe which hosts keep data, and saves the list as text', async () => {
  const { h, dialog, submit } = await open(['mac-mini']);
  expect(submit).toBeDisabled();
  const list = within(await dialog.findByRole('region', { name: 'Hosts that do not answer' }));
  expect(list.getAllByRole('listitem').map((row) => row.getAttribute('aria-label'))).toEqual([
    'mac-mini',
  ]);
  expect(list.getByText(/Data is still on mac-mini/)).toBeVisible();
  await waitFor(() => expect(submit).toBeEnabled());
  let saved: Blob | undefined;
  URL.createObjectURL = vi.fn((blob: Blob) => ((saved = blob), 'blob:list'));
  URL.revokeObjectURL = vi.fn();
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  fireEvent.click(list.getByRole('button', { name: 'Save this list' }));
  expect(click).toHaveBeenCalledOnce();
  click.mockRestore();
  expect(saved?.type).toBe('text/plain');
  expect(h.callsTo('storage.wipe')).toHaveLength(0);
  fireEvent.click(submit);
  await waitFor(() => expect(h.callsTo('storage.wipe')).toHaveLength(1));
});

it('asks every host once, and says nothing of those that answer', async () => {
  const { h, dialog, submit } = await open([]);
  expect(dialog.getByRole('status')).toHaveTextContent('Checking your hosts');
  await waitFor(() => expect(submit).toBeEnabled());
  expect(dialog.queryByRole('region')).toBeNull();
  const asked = h.callsTo('hosts.test').map(({ input }) => JSON.stringify(input));
  expect(asked.length).toBeGreaterThan(0);
  expect(new Set(asked.map((one) => /hst_\w+/.exec(one)?.[0])).size).toBe(asked.length);
});

it('writes names, vendors and addresses into the list', () => {
  const owed: HostOwedView = {
    ...{ hostId: 'hst_1', name: 'forge', reachable: false, lastSeenAt: null },
    lastSyncAt: '2026-12-01T10:00:00.000Z',
    uninstalls: [{ automationId: 'aut_1', name: 'Nightly' }],
    vaultRefs: [
      {
        ref: 'secret://provider/a',
        kind: 'provider',
        vendor: 'Acme',
        rotateUrl: 'https://acme.example/keys',
      },
      { ref: 'secret://mcp/b', kind: 'mcp' },
    ],
    oauthGrants: [],
    ...{ cleanupPending: false, stopsOwed: 0, pausesOwed: 0, controlsOwed: 0 },
  };
  const t = ((key: string, params?: { name: string }) =>
    params ? `${key} ${params.name}` : key) as never;
  expect(owedText('forge', owed, t)).toBe(
    [
      ...['forge', 'wipe.left forge', 'sync.last 2026-12-01T10:00:00.000Z', ''],
      ...['owed.automations', '- Nightly', '', 'owed.credentials'],
      ...['- Acme: https://acme.example/keys', '- secret://mcp/b', ''],
    ].join('\n'),
  );
  expect(owedText('forge', null, t)).toBe('forge\nwipe.left forge\n');
});

it('R5733: a test that was refused says nothing about the host', async () => {
  const { dialog, submit } = await open([], 'live=off&fail=hosts.test');
  const list = within(
    await dialog.findByRole('region', { name: 'Hosts that Koda could not check' }),
  );
  expect(list.getByText(/Koda could not check mac-mini/)).toBeVisible();
  expect(dialog.queryByText(/do not answer/)).toBeNull();
  await waitFor(() => expect(submit).toBeEnabled());
});
