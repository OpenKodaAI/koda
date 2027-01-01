import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { KodaClient } from '@koda/contracts/rpc';
import { createMockCore, fixtureId, type MockCore } from '..';

/** The copies of automations on hosts in the mock (L18 §5.13, L24b §4.8). */

let core: MockCore;
let api: KodaClient;
const hostId = fixtureId('hst', 'mac-mini');
const id = fixtureId('aut', 'auto-1');
beforeEach(async () => {
  vi.useFakeTimers();
  core = createMockCore({ params: new URLSearchParams('live=off') });
  api = core.client;
  await api.hosts.setAutonomy({ id: hostId, enabled: true, ackVersion: 1 });
  // Without an account that would have to be allowed first.
  for (const { grants } of core.state.connections.catalogue.values()) grants.length = 0;
});
afterEach(() => {
  core.dispose();
  vi.useRealTimers();
});
const install = async () => (await api.automations.get({ id })).hostInstall;
const heard = () => vi.advanceTimersByTimeAsync(500);

it('a host without "Run on its own" takes none, and an automation that is off neither', async () => {
  await api.hosts.setAutonomy({ id: hostId, enabled: false });
  await expect(api.automations.hostCopies({ id, hostId })).rejects.toMatchObject({
    code: 'automation.host_not_autonomous',
  });
  await api.hosts.setAutonomy({ id: hostId, enabled: true, ackVersion: 1 });
  await api.automations.setEnabled({ id, enabled: false });
  expect(await api.automations.hostCopies({ id, hostId })).toMatchObject({
    refusal: 'not_confirmed',
  });
  await expect(api.automations.installOnHost({ id, hostId })).rejects.toMatchObject({
    code: 'automation.not_installable',
  });
});

it('goes to the host, is paused there and comes back', async () => {
  const made = await api.automations.installOnHost({ id, hostId });
  expect(made.value).toMatchObject({ hostId, state: 'installing', controlOwed: true });
  await heard();
  expect(await install()).toMatchObject({
    state: 'installed',
    revInstalled: 1,
    controlOwed: false,
  });
  expect((await api.automations.get({ id })).runsOnHost).toBe(true);
  expect((await api.hosts.autonomyStatus({ id: hostId })).installs).toMatchObject([
    { automationId: id, state: 'installed', uninstallOwed: false },
  ]);
  await api.automations.setEnabled({ id, enabled: false });
  await heard();
  expect(await install()).toMatchObject({ desired: 'paused', desiredReason: 'user' });
  await api.automations.uninstallFromHost({ id });
  await heard();
  expect(await install()).toBeUndefined();
});

it('waits while the host is away, and this computer can take over at once', async () => {
  await api.automations.installOnHost({ id, hostId });
  await heard();
  await api.hosts.disconnect({ id: hostId });
  await api.automations.uninstallFromHost({ id });
  await heard();
  expect(await install()).toMatchObject({ state: 'uninstall_owed', desktopFires: false });
  expect(await api.hosts.owed({})).toMatchObject([{ hostId, uninstalls: [{ automationId: id }] }]);
  const { guardrails, autonomousHosts } = await api.status.snapshot({});
  expect(guardrails.owedOnHosts).toMatchObject([{ what: 'uninstall', count: 1 }]);
  expect(autonomousHosts).toMatchObject([{ state: 'running-on-its-own', installed: 0 }]);

  await api.hosts.takeOverAutomation({ automationId: id, ack: true });
  expect(await install()).toMatchObject({ state: 'desktop', desktopFires: true });
  expect((await api.automations.get({ id })).runsOnHost).toBe(false);
  const back = api.hosts.connect({ id: hostId });
  await vi.advanceTimersByTimeAsync(5_000);
  await back;
  await heard();
  expect(await install()).toBeUndefined();
});
