import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import type { HostLinkState } from '@koda/contracts/views/hosts';
import { createMockCore, fixtureId } from '..';

/** `hosts.*` of the mock follows the link of L24b §4.1 and refuses what the Core refuses. */

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-11-18T15:20:00') });
});
afterEach(() => {
  vi.useRealTimers();
});

function open(query = '') {
  const core = createMockCore({ params: new URLSearchParams(`live=off&${query}`) });
  onTestFinished(() => core.dispose());
  const { client } = core;
  const settle = async <T>(work: Promise<T>) => {
    const done = work.then(
      (value) => ({ value }),
      (error: { code?: string }) => ({ code: error.code }),
    );
    await vi.advanceTimersByTimeAsync(10_000);
    return done;
  };
  const add = async (address: string, extra: object = {}) =>
    (
      await client.hosts.create({
        host: { name: address, address, ...extra },
        idempotencyKey: crypto.randomUUID(),
      })
    ).value;
  const key = () => crypto.randomUUID();
  return { core, client, settle, add, key };
}
const stateOf = async (
  { client }: ReturnType<typeof open>,
  id: `hst_${string}`,
): Promise<HostLinkState | undefined> => (await client.hosts.get({ id })).linkState;

it('asks for trust the first time, connects after it and stays trusted', async () => {
  const t = open();
  const { id } = await t.add('build.example.com');
  expect(await t.settle(t.client.hosts.connect({ id, idempotencyKey: t.key() }))).toEqual({
    code: 'host.untrusted_key',
  });
  const waiting = await t.client.hosts.get({ id });
  expect(waiting).toMatchObject({ linkState: 'awaiting_trust', status: 'offline' });
  expect(waiting.hostKey).toBeUndefined();
  const sha256 = waiting.shownKey?.sha256 ?? '';
  await t.settle(t.client.hosts.trustKey({ id, sha256, idempotencyKey: t.key() }));
  expect(await t.client.hosts.get({ id })).toMatchObject({
    linkState: 'online',
    status: 'online',
    hostKey: { sha256 },
    sandbox: { mechanism: 'bwrap', relay: false },
  });
  await t.settle(t.client.hosts.disconnect({ id, idempotencyKey: t.key() }));
  expect(await stateOf(t, id)).toBe('idle');
});

it.each([
  ['nowhere.example.com', 'host.unreachable'],
  ['refuses.example.com', 'host.auth_failed'],
])('says why %s does not connect', async (address, code) => {
  const t = open();
  const { id } = await t.add(address);
  await t.settle(t.client.hosts.connect({ id, idempotencyKey: t.key() }));
  const { shownKey } = await t.client.hosts.get({ id });
  if (shownKey)
    await t.settle(
      t.client.hosts.trustKey({ id, sha256: shownKey.sha256, idempotencyKey: t.key() }),
    );
  expect((await t.client.hosts.get({ id })).error?.key).toBe(code);
});

it('keeps a changed key blocked until exactly the shown one is trusted', async () => {
  const t = open();
  const id = fixtureId('hst', 'win-build') as `hst_${string}`;
  const before = await t.client.hosts.get({ id });
  expect(before.linkState).toBe('blocked');
  expect(before.shownKey?.sha256).not.toBe(before.hostKey?.sha256);
  await t.settle(t.client.hosts.disconnect({ id, idempotencyKey: t.key() }));
  expect(await stateOf(t, id)).toBe('blocked');
  const old = before.hostKey?.sha256 ?? '';
  expect(
    await t.settle(t.client.hosts.trustKey({ id, sha256: old, idempotencyKey: t.key() })),
  ).toEqual({ code: 'host.key_mismatch_unconfirmed' });
});

it('tests a draft without keeping a host and stops at the step that failed', async () => {
  const t = open();
  const count = (await t.client.hosts.list({})).length;
  const test = async (address: string) => {
    const done = await t.settle(
      t.client.hosts.test({
        target: { draft: { name: 'x', address } },
        idempotencyKey: t.key(),
      }),
    );
    return 'value' in done ? done.value?.value : undefined;
  };
  const down = await test('nowhere.example.com');
  expect(down?.steps.at(-1)).toMatchObject({ id: 'tcp', errorCode: 'host.unreachable' });
  const fresh = await test('new.example.com');
  expect(fresh?.steps.at(-1)).toMatchObject({ id: 'hostkey', errorCode: 'host.untrusted_key' });
  expect((await t.client.hosts.list({})).length).toBe(count);
});

it('L24b §4.1, §5.9: connects a host for a port of it, and closes its ports with the link', async () => {
  const t = open();
  const hostId = fixtureId('hst', 'mac-mini') as `hst_${string}`;
  const { value } = await t.client.hosts.forwards.open({
    hostId,
    remotePort: 3_000,
    idempotencyKey: t.key(),
  });
  expect(value).toMatchObject({ remotePort: 3_000, state: 'open' });
  expect(value.localUrl).toContain(String(value.localPort));
  const idle = fixtureId('hst', 'cloud-1') as `hst_${string}`;
  const ask = (to: `hst_${string}`) =>
    t.settle(t.client.hosts.forwards.open({ hostId: to, remotePort: 80, idempotencyKey: t.key() }));
  expect(await ask(idle)).toMatchObject({ value: { value: { hostId: idle, state: 'open' } } });
  expect(await stateOf(t, idle)).toBe('online');
  expect(await ask((await t.add('nowhere.example.com')).id)).toEqual({ code: 'host.unreachable' });
  await t.settle(t.client.hosts.disconnect({ id: hostId, idempotencyKey: t.key() }));
  expect(
    (await t.client.hosts.forwards.list({ hostId })).filter((f) => f.state === 'open'),
  ).toEqual([]);
});

it('starts with only this computer on a first run', async () => {
  expect((await open('seed=empty').client.hosts.list({})).map(({ id }) => id)).toEqual([
    'hst_local',
  ]);
});

it('L24b §4.3: installs Koda on a host once, and tells each step', async () => {
  const t = open();
  const id = fixtureId('hst', 'mac-mini') as `hst_${string}`;
  const host = t.core.state.hosts.get(id);
  host.mode = 'remote-core';
  host.core = { state: 'none' };
  const ask = () => t.client.hosts.installCore({ id, idempotencyKey: t.key() });
  const { jobId } = (await ask()).value;
  expect((await ask()).value.jobId).toBe(jobId);
  expect((await t.client.hosts.get({ id })).coreState).toBe('installing');
  await vi.advanceTimersByTimeAsync(10_000);
  const steps: string[] = [];
  for await (const frame of await t.client.hosts.job({ jobId }))
    if (frame.type === 'items') steps.push(...frame.items.map(({ step }) => step));
  expect([...new Set(steps)]).toEqual([
    ...['connect', 'inspect', 'download', 'verify', 'upload', 'unpack', 'place', 'start'],
  ]);
  expect(await t.client.hosts.get({ id })).toMatchObject({
    coreState: 'installed',
    coreVersion: '0.0.0-mock',
  });
});

it('L24b §5.30: installs Koda on a Windows host as well', async () => {
  const t = open();
  const id = fixtureId('hst', 'win-build') as `hst_${string}`;
  const host = t.core.state.hosts.get(id);
  host.link.state = 'online';
  host.mode = 'remote-core';
  host.core = { state: 'none' };
  await t.client.hosts.installCore({ id, idempotencyKey: t.key() });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(await t.client.hosts.get({ id })).toMatchObject({
    coreState: 'installed',
    coreVersion: '0.0.0-mock',
  });
});

it('L24b §5.29: a host without a build of its own takes Koda only after a yes, on its Node 24', async () => {
  const t = open();
  const at = async (address: string) => {
    const { id } = await t.add(address, { mode: 'remote-core' });
    await t.settle(t.client.hosts.connect({ id, idempotencyKey: t.key() }));
    const sha256 = (await t.client.hosts.get({ id })).shownKey?.sha256 ?? '';
    await t.settle(t.client.hosts.trustKey({ id, sha256, idempotencyKey: t.key() }));
    return id;
  };
  const id = await at('bsd.example.com');
  expect((await t.client.hosts.get({ id })).capabilities?.portable).toEqual({
    node: true,
    script: true,
  });
  const ask = (host: `hst_${string}`, ack: object = {}) =>
    t.client.hosts.installCore({ id: host, ...ack, idempotencyKey: t.key() });
  const refused = { code: 'host.portable_ack_required' };
  await expect(ask(id)).rejects.toMatchObject(refused);
  // A yes to another text is no yes to this one.
  await expect(ask(id, { portableAckVersion: 2 })).rejects.toMatchObject(refused);
  expect((await t.client.hosts.get({ id })).coreState).toBe('none');
  await ask(id, { portableAckVersion: 1 });
  await vi.advanceTimersByTimeAsync(10_000);
  expect((await t.client.hosts.get({ id })).coreState).toBe('installed');
  // The yes stays with the installation.
  await ask(id);
  await vi.advanceTimersByTimeAsync(10_000);
  const old = await at('old-bsd.example.com');
  const { jobId } = (await ask(old, { portableAckVersion: 1 })).value;
  await vi.advanceTimersByTimeAsync(10_000);
  const said: unknown[] = [];
  for await (const frame of await t.client.hosts.job({ jobId }))
    if (frame.type === 'items') said.push(...frame.items);
  expect(said.at(-1)).toMatchObject({
    error: { code: 'host.unsupported_platform', params: { node: '24' } },
  });
  expect((await t.client.hosts.get({ id: old })).coreState).toBe('install_failed');
});

it('L24b §5.34: brings a runtime once for two clicks, and none to a host that does not answer', async () => {
  const t = open();
  const id = fixtureId('hst', 'mac-mini') as `hst_${string}`;
  const ask = (to: string) =>
    t.client.hosts.installRuntime({
      ...{ id: to as `hst_${string}`, kind: 'uv', idempotencyKey: t.key() },
    });
  const { jobId } = (await ask(id)).value;
  expect((await ask(id)).value.jobId).toBe(jobId);
  await vi.advanceTimersByTimeAsync(10_000);
  const known = await t.client.hosts.get({ id });
  expect(known.managedRuntimes).toMatchObject([{ kind: 'uv', version: '0.13.16' }]);
  expect(known.offeredRuntimes.map(({ kind }) => kind)).toEqual(['node', 'uv']);
  const { id: away } = await t.add('nowhere.example.com');
  expect(await t.settle(ask(away))).toEqual({ code: 'host.unreachable' });
  const windows = fixtureId('hst', 'win-build') as `hst_${string}`;
  t.core.state.hosts.get(windows).link.state = 'online';
  await ask(windows);
  await vi.advanceTimersByTimeAsync(10_000);
  const there = await t.client.hosts.get({ id: windows });
  expect(there.managedRuntimes).toMatchObject([{ kind: 'uv', version: '0.13.16' }]);
  expect(there.offeredRuntimes[0]?.url).toMatch(/\.zip$/);
});

it('L24b §5.22: refuses an update that would cut work, and one of a host that is newer', async () => {
  const t = open();
  const id = fixtureId('hst', 'mac-mini') as `hst_${string}`;
  const host = t.core.state.hosts.get(id);
  host.core = { state: 'installed', version: '0.8.0' };
  host.runs = 1;
  const update = (input: object) =>
    t.client.hosts.updateCore({ id, whenIdle: false, idempotencyKey: t.key(), ...input });
  await expect(update({})).rejects.toMatchObject({ code: 'host.busy' });
  await update({ stopRuns: true });
  await vi.advanceTimersByTimeAsync(10_000);
  expect((await t.client.hosts.get({ id })).coreVersion).toBe('0.0.0-mock');
  host.core = { state: 'newer_on_host', version: '9.0.0' };
  await expect(update({ whenIdle: true })).rejects.toMatchObject({ code: 'host.core_newer' });
  const plain = fixtureId('hst', 'cloud-1') as `hst_${string}`;
  await expect(
    t.client.hosts.installCore({ id: plain, idempotencyKey: t.key() }),
  ).rejects.toMatchObject({ code: 'host.mode_unavailable' });
});

it('L24b §5.2: a jump host of the SSH file has a hidden row, and its question is its own', async () => {
  const t = open();
  const { client } = t;
  const { value: inner } = await client.hosts.create({
    host: { name: 'inner', sshConfigAlias: 'behind-bastion' },
    idempotencyKey: t.key(),
  });
  const connect = () => t.settle(client.hosts.connect({ id: inner.id, idempotencyKey: t.key() }));
  expect(await connect()).toEqual({ code: 'host.untrusted_key' });
  const [hop] = (await client.hosts.list({ includeHidden: true })).filter(({ hidden }) => hidden);
  if (!hop) throw new Error('no hidden host');
  expect((await client.hosts.list({})).some(({ id }) => id === hop.id)).toBe(false);
  const waiting = await client.hosts.get({ id: inner.id });
  expect(waiting).toMatchObject({ via: hop.id, linkState: 'awaiting_trust' });
  expect(waiting.jumpHostIds).toEqual([hop.id]);
  expect(waiting.shownKey).toBeUndefined();

  const { shownKey } = await client.hosts.get({ id: hop.id });
  const sha256 = shownKey?.sha256 ?? '';
  // Nobody is asked by a yes to a key, and this server wants a code.
  await t.settle(client.hosts.trustKey({ id: hop.id, sha256, idempotencyKey: t.key() }));
  expect(await stateOf(t, hop.id)).toBe('needs_user');
  const done = client.hosts.connect({ id: inner.id, idempotencyKey: t.key() }).catch(() => {});
  await vi.advanceTimersByTimeAsync(2_000);
  const { prompt } = await client.hosts.get({ id: inner.id });
  expect(prompt).toMatchObject({ hostId: hop.id });
  // Without an answer the form expires.
  await vi.advanceTimersByTimeAsync(31 * 60_000);
  await done;
});

it('L24b §5.3: known_hosts is asked too, and a key that it revokes is never trusted', async () => {
  const t = open();
  const check = async (address: string) => {
    const { id } = await t.add(address);
    await t.settle(t.client.hosts.connect({ id, idempotencyKey: t.key() }));
    const { keyCheck, shownKey, linkState } = await t.client.hosts.get({ id });
    const sha256 = shownKey?.sha256 ?? '';
    const answer = await t.settle(t.client.hosts.trustKey({ id, sha256, idempotencyKey: t.key() }));
    return { keyCheck, linkState, answer };
  };
  const moved = await check('moved.example.com');
  expect(moved).toMatchObject({
    linkState: 'blocked',
    keyCheck: { verdict: 'changed', against: { from: 'known_hosts', line: 7 } },
  });
  expect(moved.answer).toHaveProperty('value');
  expect(await check('revoked.example.com')).toMatchObject({
    keyCheck: { verdict: 'revoked', against: { line: 12 } },
    answer: { code: 'host.key_mismatch' },
  });
});
