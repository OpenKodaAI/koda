import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { HostAutonomyInstall, HostAutonomyStatus, HostOwedView } from '@/services';
import { HostsSection } from '../HostsSection';
import { setupSection } from '../settings-test';
import { BootNotes, bootText } from './BootService';
import { installText } from './HostInstalls';
import { OwedFacts } from './OwedFacts';

const SLOW = { timeout: 30_000 };
const row = () => screen.findByRole('listitem', { name: 'mac-mini' });
const click = (name: string | RegExp, role = 'button') =>
  fireEvent.click(screen.getByRole(role, { name }));
const calls = (h: Awaited<ReturnType<typeof show>>) =>
  h.callsTo('hosts.setAutonomy').map(({ input }) => input);

async function show() {
  Element.prototype.scrollIntoView ??= vi.fn();
  const h = await setupSection();
  h.show(<HostsSection />);
  await row();
  click('Details of mac-mini');
  return h;
}
async function turnOn(more?: () => void) {
  fireEvent.click(await screen.findByRole('button', { name: 'Let it run on its own' }));
  await screen.findByRole('dialog', { name: 'Let mac-mini run on its own?' });
  click('I understand and want to turn it on', 'checkbox');
  more?.();
  click('Turn on');
  await screen.findByRole('region', { name: 'Run on its own on mac-mini' });
  await screen.findByRole('button', { name: 'Turn off' });
}

it('says the risk first, and sends nothing before the person accepts it', async () => {
  const h = await show();
  fireEvent.click(await screen.findByRole('button', { name: 'Let it run on its own' }));
  const dialog = within(await screen.findByRole('dialog', { name: /run on its own/ }));
  expect(dialog.getByText(/Whoever controls that account/)).toBeVisible();
  expect(dialog.getByText(/kill switch reaches mac-mini only while/)).toBeVisible();
  click('Turn on');
  expect(await dialog.findByRole('alert')).toHaveTextContent('Read and accept');
  click('I understand and want to turn it on', 'checkbox');
  fireEvent.change(dialog.getByLabelText('Share of your budgets'), { target: { value: '0' } });
  click('Turn on');
  expect(await dialog.findByText('Enter a number from 1 to 100.')).toBeVisible();
  expect(calls(h)).toEqual([]);
  fireEvent.change(dialog.getByLabelText('Share of your budgets'), { target: { value: '35' } });
  click('Turn on');
  expect(await screen.findByRole('button', { name: 'Turn off' })).toBeVisible();
  expect(calls(h)).toEqual([
    expect.objectContaining({
      ...{ enabled: true, ackVersion: 1, envelopePct: 35, maxOfflineDays: 30, orphanDays: 30 },
      ...{ webhookBase: null, devicePath: false },
    }),
  ]);
  expect(calls(h)[0]).not.toHaveProperty('orphanAckVersion');
});

it('asks a second time for credentials that nobody deletes, also on a later change', async () => {
  const h = await show();
  await turnOn();
  click('Change');
  const dialog = within(await screen.findByRole('dialog', { name: /How mac-mini runs/ }));
  expect(dialog.queryByRole('checkbox', { name: /I understand and want/ })).toBeNull();
  click('Never', 'checkbox');
  expect(dialog.getByText(/If you lose this computer/)).toBeVisible();
  click('Save');
  expect(await dialog.findByRole('alert')).toBeVisible();
  expect(calls(h)).toHaveLength(1);
  click('I understand that nothing deletes them for me', 'checkbox');
  click('Save');
  await waitFor(() => expect(calls(h)).toHaveLength(2));
  expect(calls(h)[1]).toMatchObject({ orphanDays: null, orphanAckVersion: 1 });
  expect(calls(h)[1]).not.toHaveProperty('ackVersion');
  // R5448: another window may have closed the way for devices meanwhile, so nothing else is sent.
  expect(calls(h)[1]).not.toHaveProperty('devicePath');
  expect(calls(h)[1]).not.toHaveProperty('envelopePct');
});

it('gives the room of the host for the relay and pairs a device that only reads and answers', async () => {
  const h = await show();
  await h.core.client.remote.configure({ relayUrl: 'https://relay.example.com' });
  await turnOn(() => {
    click(/^Let my devices answer this host/, 'checkbox');
    expect(screen.getByText(/Whoever holds a paired device/)).toBeVisible();
  });
  expect(await screen.findByText(/^koda-relay --room [\w-]{43} /)).toBeVisible();
  expect(await screen.findByText('mac-mini is in its room at the relay.')).toBeVisible();
  click('Pair a device with mac-mini');
  const ask = within(await screen.findByRole('dialog', { name: 'Is this your device?' }, SLOW));
  expect(ask.getAllByRole('checkbox')).toHaveLength(2);
  expect(ask.getByRole('checkbox', { name: /^Approve/ })).toBeChecked();
  fireEvent.click(ask.getByRole('button', { name: 'Allow' }));
  await waitFor(() => expect(h.callsTo('remote.pairing.approve')).toHaveLength(1));
  const id = (await row()).dataset['host'];
  expect(h.callsTo('remote.pairing.start')[0]?.input).toMatchObject({
    ...{ hostId: id, scopes: ['read', 'approve'], expiresInDays: null },
  });
  await waitFor(async () =>
    expect(await h.core.client.remote.devices.list({})).toContainEqual(
      expect.objectContaining({ hostId: id, scopes: ['read', 'approve'] }),
    ),
  );
}, 60_000);

it('says that a host that is away hears the end later', async () => {
  const h = await show();
  await turnOn();
  click('Disconnect mac-mini');
  await within(await row()).findByRole('button', { name: 'Connect mac-mini' });
  click('Turn off');
  const dialog = within(await screen.findByRole('dialog', { name: /Stop mac-mini/ }));
  expect(await dialog.findByText(/keep running there until it connects/)).toBeVisible();
  fireEvent.click(dialog.getByRole('button', { name: 'Turn off' }));
  await waitFor(() => expect(calls(h)).toHaveLength(2));
  expect(calls(h)[1]).toMatchObject({ enabled: false });
  expect(await screen.findByRole('button', { name: 'Let it run on its own' })).toBeVisible();
});

it('names everything that stays on a host, and links only to web addresses', async () => {
  await setupSection();
  const owed: HostOwedView = {
    ...{ hostId: 'hst_1', name: 'old', reachable: false, lastSeenAt: null, lastSyncAt: null },
    uninstalls: [{ automationId: 'aut_1', name: 'Nightly report' }],
    vaultRefs: [
      {
        ref: 'provider:one',
        kind: 'provider',
        vendor: 'Anthropic',
        rotateUrl: 'https://a.example',
      },
      { ref: 'env:two', kind: 'env', rotateUrl: 'javascript:alert(1)' },
    ],
    oauthGrants: [
      {
        ...{ grantId: 'hgr_1', vendor: 'GitHub', accountLabel: 'Work', status: 'revoke_owed' },
        ...{ revocable: 'manual', manualUrl: 'https://g.example' },
      },
    ],
    ...{ cleanupPending: true, stopsOwed: 1, pausesOwed: 0, controlsOwed: 1 },
  };
  render(<OwedFacts owed={owed} />);
  expect(screen.getByText('Nightly report')).toBeVisible();
  expect(screen.getByText(/GitHub · Work/)).toBeVisible();
  expect(screen.getByText('env:two')).toBeVisible();
  expect(screen.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual([
    'https://a.example',
    'https://g.example',
  ]);
  expect(screen.getByText('2 stops or pauses have not reached it')).toBeVisible();
});

it('L24b AC 102: giving up a host says since when nothing of it will appear, and what may fire again', async () => {
  const h = await show();
  const { value } = await h.core.client.hosts.create({
    host: { name: 'lost', address: 'nowhere.example.com' },
  });
  await screen.findByRole('listitem', { name: 'lost' });
  Object.assign(h.core.state.hosts.get(value.id), {
    cleanupPending: true,
    lastSeenAt: '2026-06-01T10:00:00.000Z',
  });
  h.core.state.hosts.changed(value.id);
  fireEvent.click(await screen.findByRole('button', { name: 'Give up lost' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Give up lost?' }));
  const last = await dialog.findByText(/^Last sync:/);
  expect(last.querySelector('time')).toHaveAttribute('datetime', '2026-06-01T10:00:00.000Z');
  expect(
    dialog.getByText(
      'Runs since the last sync will not appear here, and events that the host has handled may fire again.',
    ),
  ).toBeVisible();
  click('Give it up');
  expect(await screen.findByText(/Nothing of yours is left there/)).toBeVisible();
  expect(h.callsTo('hosts.abandon')[0]?.input).toMatchObject({ id: value.id, confirm: true });
});

it('says the last sync before a host is removed or its data is deleted', async () => {
  await show();
  for (const [item, title] of [
    ['Remove host', /^Remove mac-mini/],
    ['Delete Koda data there', /^Delete Koda data on mac-mini/],
  ] as const) {
    fireEvent.keyDown(await screen.findByRole('button', { name: 'More actions for mac-mini' }), {
      key: 'Enter',
    });
    fireEvent.click(await screen.findByRole('menuitem', { name: item }));
    const dialog = within(await screen.findByRole('dialog', { name: title }));
    expect(await dialog.findByText(/^Last sync:/)).toBeVisible();
    // Nothing is lost while the host can still be read.
    expect(dialog.queryByText(/will not appear here/)).toBeNull();
    fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
  }
});

it('offers to turn it on again when the key file was open to others', async () => {
  const h = await show();
  await turnOn();
  const id = (await row()).dataset['host'] ?? '';
  h.core.state.hosts.get(id).link.error = 'vault.key_file_insecure';
  h.core.state.hosts.changed(id);
  fireEvent.click(await screen.findByRole('button', { name: 'Turn on again' }));
  await screen.findByRole('dialog', { name: 'Let mac-mini run on its own?' });
  click('I understand and want to turn it on', 'checkbox');
  click('Turn on');
  await waitFor(() => expect(calls(h)).toHaveLength(2));
  expect(calls(h)[1]).toMatchObject({ enabled: true, ackVersion: 1 });
  await waitFor(() => expect(screen.queryByText(/could read its key file/)).toBeNull());
});

it('puts what a person has to know about an install first', () => {
  const one: HostAutonomyInstall = {
    ...{ installId: 'ins_1', automationId: 'aut_1', name: 'One' },
    ...{ state: 'installed', desired: 'installed' },
    ...{ revWanted: 2, revInstalled: 2, uninstallOwed: false, leaseUntil: null },
  };
  const paused = { state: 'paused', at: '2026-01-01T00:00:00.000Z' };
  expect(
    [
      one,
      { ...one, revInstalled: 1 },
      { ...one, revInstalled: null },
      { ...one, desired: 'paused' as const },
      { ...one, observed: paused },
      { ...one, observed: paused, uninstallOwed: true },
    ].map(installText),
  ).toEqual(['installed', 'older', 'waiting', 'pausing', 'paused', 'removing']);
});

it('L24b §5.33.5: shows every file and command of the boot service before it is written, and what it became', async () => {
  const h = await show();
  await turnOn(() => {
    expect(screen.queryByRole('button', { name: 'Show what is written there' })).toBeNull();
    click(/^Start with the host/, 'checkbox');
    click('Show what is written there');
    expect(screen.getByText(/systemd\/user\/koda-core-/)).toBeVisible();
    expect(screen.getByText(/^\[Service\]/)).toBeVisible();
    expect(screen.getByText(/systemctl --user enable/)).toBeVisible();
  });
  expect(calls(h)[0]).toMatchObject({ bootService: true });
  const fact = async () =>
    (await screen.findByText('Start with the host', { selector: 'dt' })).nextElementSibling;
  await waitFor(async () => expect(await fact()).toHaveTextContent('Yes'));

  const host = h.core.state.hosts.get((await row()).dataset['host'] ?? '');
  host.boot = 'failed';
  h.core.state.hosts.changed(host.id);
  expect(await screen.findByText(/has no service manager for your account/)).toBeVisible();
  expect(await fact()).toHaveTextContent('Could not be set up');
  click('Change');
  await screen.findByRole('dialog', { name: /How mac-mini runs/ });
  expect(screen.getByRole('checkbox', { name: /^Start with the host/ })).toBeChecked();
  click(/^Start with the host/, 'checkbox');
  click('Save');
  await waitFor(() => expect(calls(h)[1]).toMatchObject({ bootService: false }));
  await waitFor(async () => expect(await fact()).toHaveTextContent('No'));
});

it('L24b §5.33.5: offers the command of an administrator when only a sign-in starts it', () => {
  const status: HostAutonomyStatus = {
    ...{ enabled: true, bootService: 'installed', installs: [], vaultRefs: 0, envelope: null },
    ...{ lastSyncAt: null, quiesced: false, room: null },
    boot: {
      ...{ files: [], commands: [], startsAt: 'login', failedStep: null },
      adminCommand: "sudo loginctl enable-linger 'ada'",
    },
  };
  expect(bootText(status)).toBe('atLogin');
  render(<BootNotes name="studio" status={status} />);
  expect(screen.getByText("sudo loginctl enable-linger 'ada'")).toBeVisible();
  expect(screen.getByRole('button', { name: 'Copy' })).toBeVisible();
  // Turned off while the host was away: it is still there.
  expect(bootText({ ...status, bootService: 'none' })).toBe('removing');
  const { boot: _boot, ...away } = status;
  expect(bootText({ ...away, bootService: 'none' })).toBe('none');
});

it('R5432: another computer at the address asks for the way back or the end, and says what goes on', async () => {
  const h = await show();
  await turnOn();
  const { hosts } = h.core.client;
  const id = ((await row()).dataset['host'] ?? '') as `hst_${string}`;
  h.core.state.hosts.get(id).keepConnected = false;
  await hosts.update({ id, patch: { address: 'mac-other.local' } });
  await hosts.connect({ id }).catch(() => undefined);
  const { sha256 } = (await hosts.get({ id })).shownKey ?? { sha256: '' };
  await hosts.trustKey({ id, sha256 });
  const card = within(await row());
  expect(await card.findByText(/^Another computer answers at this address/)).toBeVisible();
  fireEvent.click(card.getByRole('button', { name: 'Change the address' }));
  const edit = within(await screen.findByRole('dialog'));
  fireEvent.click(edit.getByRole('button', { name: 'Cancel' }));
  fireEvent.click(card.getByRole('button', { name: 'Not now' }));
  await waitFor(() => expect(h.callsTo('hosts.disconnect')).toHaveLength(1));
  await waitFor(() => expect(card.queryByText(/^Another computer answers/)).toBeNull());
  fireEvent.click(card.getByRole('button', { name: 'Connect mac-mini' }));
  fireEvent.click(await card.findByRole('button', { name: 'Give up mac-mini' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Give up mac-mini?' }));
  expect(await dialog.findByText(/may fire again/)).toBeVisible();
  fireEvent.click(dialog.getByRole('button', { name: 'Give it up' }));
  await waitFor(() => expect(h.callsTo('hosts.abandon')).toHaveLength(1));
});

it('R5433, R5434: says why the data is still there, and gives the line of an administrator', async () => {
  const h = await show();
  const host = h.core.state.hosts.get((await row()).dataset['host'] ?? '');
  host.cleanupError = { code: 'host.install_failed', step: 'boot', reason: 'not_ours' };
  host.adminUndo = "sudo loginctl disable-linger 'dev'";
  fireEvent.keyDown(await screen.findByRole('button', { name: 'More actions for mac-mini' }), {
    key: 'Enter',
  });
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete Koda data there' }));
  const dialog = within(await screen.findByRole('dialog', { name: /^Delete Koda data on/ }));
  fireEvent.click(dialog.getByRole('button', { name: 'Delete the data' }));
  expect(await dialog.findByText(/could not take back the service/)).toHaveTextContent(
    'A file with the name of the service is not from Koda.',
  );
  expect(dialog.getByText("sudo loginctl disable-linger 'dev'")).toBeVisible();
  expect(dialog.getByRole('button', { name: 'Copy' })).toBeVisible();
  // It answered, so nothing here says that it did not.
  expect(screen.queryByText(/did not answer/)).toBeNull();
  for (const close of dialog.getAllByRole('button', { name: 'Close' }).slice(-1))
    fireEvent.click(close);
  expect(await screen.findByRole('button', { name: 'Give up mac-mini' })).toBeVisible();
});

it('R5437: says what the other hosts leave of the budgets, and takes no more', async () => {
  const h = await show();
  const { value } = await h.core.client.hosts.create({
    host: { name: 'other', address: 'other.local' },
  });
  Object.assign(h.core.state.hosts.get(value.id), { autonomyOn: true, envelopePct: 70 });
  const id = (await row()).dataset['host'] as `hst_${string}`;
  fireEvent.click(await screen.findByRole('button', { name: 'Let it run on its own' }));
  const dialog = within(await screen.findByRole('dialog'));
  expect(await dialog.findByText(/The other hosts leave 30% to give/)).toBeVisible();
  const share = dialog.getByLabelText('Share of your budgets');
  fireEvent.change(share, { target: { value: '31' } });
  click('I understand and want to turn it on', 'checkbox');
  click('Turn on');
  expect(await dialog.findByText('Enter a number from 1 to 30.')).toBeVisible();
  expect(calls(h)).toHaveLength(0);
  await expect(
    h.core.client.hosts.setAutonomy({ id, enabled: true, ackVersion: 1, envelopePct: 31 }),
  ).rejects.toMatchObject({ code: 'rpc.invalid_input' });
  fireEvent.change(share, { target: { value: '30' } });
  click('Turn on');
  await waitFor(() => expect(calls(h).at(-1)).toMatchObject({ envelopePct: 30 }));
});
