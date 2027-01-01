import { expect, it } from 'vitest';
import { toKodaError } from '@koda/contracts/errors';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture } from './m4-fixture';
import { localCheckout } from './m6-checkout-fixture';
import { statusWindow } from './m8-status-fixture';
import { forbidden, remoteOf } from './m10-remote-fixture';

/** What the rest of the app sees of remote access: the bar, the tray and main. */

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));

it('L22 AC 30: the bar says nothing of remote access before it was set up, and counts devices after', async () => {
  const t = await desktop();
  expect(await t.client.status.snapshot({})).not.toHaveProperty('remote');
  const bar = await statusWindow(t);
  const remote = await remoteOf(t);
  await bar.shows({ remote: { enabled: true, state: 'listening', devicesConnected: 0 } });
  const { client, phone, key } = await remote.device();
  // Until it says something, the Core only knows that somebody has a message of this phone.
  await client.system.health({});
  await bar.shows({ remote: { enabled: true, state: 'listening', devicesConnected: 1 } });
  const second = await remote.open(key);
  await second.client.system.health({});
  await bar.shows({ remote: { enabled: true, state: 'listening', devicesConnected: 1 } });
  second.phone.ws.terminate();
  phone.ws.terminate();
  await bar.shows({ remote: { enabled: true, state: 'listening', devicesConnected: 0 } });
  await t.client.remote.disable({});
  await bar.shows({ remote: { enabled: false, state: 'off', devicesConnected: 0 } });
});

it('L24 AC 27 / L01 AC 7: a server that listens keeps the app open, and awake when the person wants it', async () => {
  const t = await desktop();
  const activity = () => t.client.system.activity({});
  // By default the computer is awake for as long as Koda is open, and there is nothing to ask.
  await t.client.settings.set({ key: 'keepAwake', value: false });
  expect(await activity()).toMatchObject({ keepAwake: false });
  expect(await activity()).not.toMatchObject({ remoteListening: true });
  await remoteOf(t);
  await t.client.remote.configure({ keepAwake: true });
  expect(await activity()).toMatchObject({ remoteListening: true, keepAwake: true });
  // Main hears it without asking.
  t.clock.advance(1_000);
  expect(
    t.hostBridge.calls.filter(({ method }) => method === 'tray.setState').at(-1),
  ).toMatchObject({ params: { activity: { remoteListening: true, keepAwake: true } } });
  await t.client.remote.configure({ keepAwake: false });
  expect(await activity()).toMatchObject({ remoteListening: true, keepAwake: false });
  await t.client.remote.configure({ keepAwake: true });
  await t.client.remote.disable({});
  expect(await activity()).toMatchObject({ keepAwake: false });
  expect(await activity()).not.toMatchObject({ remoteListening: true });
});

it('R4416: a phone sees the branch of its own focus and never that of a window', async () => {
  const t = await desktop();
  const { repoId, worktreeId } = await localCheckout(t, 'sha1');
  const { value: linked } = await t.client.code.createWorktree({
    repoId,
    from: { ref: 'main' },
    name: 'linked',
  });
  const remote = await remoteOf(t);
  const [one, two] = [await remote.device(), await remote.device()];
  const window = await statusWindow(t, { focus: { worktreeId } });
  const phone = await statusWindow({ client: one.client, clock: t.clock }, { clientId: 'phone' });
  // The other phone uses the same name. The Core gives each connection its own.
  const other = await statusWindow({ client: two.client, clock: t.clock }, { clientId: 'phone' });
  await window.shows({ worktreeId });
  expect(phone.now()).not.toHaveProperty('branch');
  await one.client.status.setFocus({ clientId: 'phone', worktreeId: linked.id });
  await phone.shows({ worktreeId: linked.id, branch: linked.branch });
  expect(window.now()).toMatchObject({ worktreeId });
  expect(other.now()).not.toHaveProperty('branch');
  expect(await two.client.status.snapshot({})).not.toHaveProperty('branch');
});

it('L20 AC 29: a paired device adds no project and opens nothing on this computer', async () => {
  const t = await desktop();
  const { worktreeId, repoId } = await localCheckout(t, 'sha1');
  const remote = await remoteOf(t);
  const { client } = await remote.device(['read', 'chat', 'approve', 'manage']);
  const { code } = client;
  const refused = (work: Promise<unknown>) => work.then(() => 'served', toKodaError);
  for (const call of [
    code.addProject({ path: 'g'.repeat(22) }),
    code.trustProject({ repoId, reviewHash: 'a'.repeat(64) }),
    code.openInEditor({ worktreeId, path: 'a.md' }),
  ])
    expect(await refused(call)).toMatchObject(forbidden('local_only'));
});
