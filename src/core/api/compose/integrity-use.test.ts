import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { GuardrailLimits } from '@koda/contracts/entities/guardrails';
import type { KodaClient } from '@koda/contracts/rpc';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { KodaError } from '../../kernel';
import type { HostBridge } from '../ports';
import { fakeHostBridge } from '../testing';
import { POLL, desktopFixture, type Desktop } from './m4-fixture';

/**
 * L03 §5.14, R5840: "Data that protects you was changed outside Koda" is never said of what Koda
 * wrote itself. Each case is one thing a person does in the app. Then the rows are judged as the
 * next start does it, off macOS and with the anchor in a Keychain that answers over the bridge.
 */

/** Main with the Keychain of this computer: each answer comes in a later turn of the loop. */
async function keychainDesktop(keychain = { answers: true }) {
  const items = new Map<string, string>();
  const later = () => new Promise((resolve) => setImmediate(resolve));
  // The desktop makes its own bridge, after this one is handed to it.
  const own: { bridge?: HostBridge } = {};
  const anchors = fakeHostBridge({
    'vault.anchorRead': async ({ instanceId }) => {
      await later();
      return { anchor: items.get(instanceId) ?? null };
    },
    'vault.anchorWrite': async ({ instanceId, anchor }) => {
      await later();
      if (!keychain.answers) throw new KodaError('core.no_host');
      items.set(instanceId, anchor);
      return { ok: true };
    },
  });
  const hostBridge: HostBridge = {
    call: (method, params) =>
      (method.startsWith('vault.anchor') ? anchors : (own.bridge ?? anchors)).call(method, params),
  };
  const runtime = { platform: 'darwin' as const, node: process.versions.node };
  const t = await desktopFixture(start, undefined, undefined, undefined, () => ({
    outside: () => ({ hostBridge, runtime }),
  }))();
  own.bridge = t.hostBridge;
  return t;
}

const start = () => startFakeProviderServer([...defaultRoutes]);
const places = {
  'the anchor in the database': desktopFixture(start),
  'the anchor in the Keychain': () => keychainDesktop(),
};

const reported = (t: Desktop) =>
  t.db
    .prepare("select payload from events where name = 'row_mac.invalid'")
    .pluck()
    .all()
    .map((payload) => JSON.parse(String(payload)) as object);

/** After a new start the rows count as written (`seen`), and nothing is reported. */
async function untouched<T>(t: Desktop, seen: () => Promise<T>, expected: T) {
  await t.restart();
  await expect.poll(seen, POLL).toEqual(expected);
  expect((await t.client.guardrails.state({})).integrity).toEqual({
    reviewPending: false,
    resets: [],
    anchorUnconfirmed: null,
  });
  expect(reported(t)).toEqual([]);
}

const LIMITS: GuardrailLimits = {
  attendedMinutes: 90,
  unattendedMinutes: 200,
  remoteCallMinutes: 7,
  unattendedWallMinutes: 45,
  identicalCalls: 4,
  repeatedCallResults: 9,
  consecutiveFailures: 6,
};

async function starters(client: KodaClient, key: string, ids: readonly ('lead' | 'builder')[]) {
  const { value } = await client.onboarding.createTeam({
    starters: ids.map((id) => ({ id, name: `The ${id}`, role: 'Starter' })),
    idempotencyKey: key,
  });
  return value;
}
async function starter(client: KodaClient) {
  const [agent] = await starters(client, '01JM0CK0000000000000SEED02', ['lead']);
  if (!agent) throw new Error('no agent');
  return agent;
}

describe.each(Object.entries(places))('%s', { timeout: 120_000 }, (_place, desktop) => {
  it('R5840: limits, a limit lowered while locked, and budgets', async () => {
    const t = await desktop();
    const limits = async () => (await t.client.guardrails.state({})).limits;
    await t.client.guardrails.setLimits(LIMITS);
    expect(await limits()).toEqual(LIMITS);
    await t.client.guardrails.setBudget({ scope: 'run', limitMicroUsd: 9_000_000 });
    await untouched(t, limits, LIMITS);

    await t.restart(false, { locked: true });
    await t.client.guardrails.setLimits({ identicalCalls: 3 });
    await t.client.guardrails.setBudget({ scope: 'run', limitMicroUsd: 2_000_000 });
    await t.unlock();
    await untouched(t, limits, { ...LIMITS, identicalCalls: 3 });
  });

  it('R5840: a team, a copy, an import, a wider mode and a deleted agent', async () => {
    const t = await desktop();
    const { client } = t;
    await client.settings.set({ key: 'permissionMode', value: 'auto-edit' });
    const agents = await starters(client, '01JM0CK0000000000000SEED01', ['lead', 'builder']);
    const iris = agents[1];
    if (!iris) throw new Error('no team');
    await client.agents.update({
      id: iris.id,
      rev: iris.rev,
      patch: { permissions: { mode: 'full-access', canPublish: true } },
    });
    const { value: copy } = await client.agents.duplicate({ id: iris.id });
    t.dialogs.save = join(t.home, 'traveler');
    const { path } = (
      await client.agents.export({ id: iris.id, include: { memory: false, knowledgeFiles: false } })
    ).value;
    const { value: review } = await client.agents.importStage({
      grant: await t.grant(path, 'directory'),
    });
    const { value: imported } = await client.agents.importCommit({
      importId: review.importId,
      name: 'Traveler',
      acceptSkills: [],
      trustScripts: [],
      acceptMemory: 'none',
      pinMemory: [],
    });
    await client.agents.delete({ id: copy.id, confirmName: copy.name });
    const kept = async () => ({
      mode: (await t.client.agents.get({ id: iris.id })).permissions.mode,
      folder: (await t.client.agents.get({ id: imported.id })).storage.outputDir,
    });
    await untouched(t, kept, { mode: 'full-access', folder: imported.storage.outputDir });
  });
});

it('R5840: an agent whose signature never came is strict and is not reported', async () => {
  const keychain = { answers: true };
  const t = await keychainDesktop(keychain);
  await t.client.settings.set({ key: 'permissionMode', value: 'full-access' });
  keychain.answers = false;
  const agent = await starter(t.client);
  expect(agent.permissions.mode).toBe('ask');
  keychain.answers = true;
  const kept = async () => {
    const now = await t.client.agents.get({ id: agent.id });
    return { mode: now.permissions.mode, folder: now.storage.outputDir };
  };
  await untouched(t, kept, { mode: 'ask', folder: agent.storage.outputDir });
}, 120_000);
