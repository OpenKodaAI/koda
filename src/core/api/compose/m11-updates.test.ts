import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import type { Activity } from '@koda/contracts/host-bridge';
import type { UpdateState } from '@koda/contracts/views/release';
import { packageManifest, releaseKey } from '../../../../test/fixtures/updater/feeds';
import { createDomainBus, KodaError } from '../../kernel';
import { tempDir, testKernel } from '../../kernel/testing';
import { createInProcessClient, fakeHostBridge, openTestCore } from '../testing';
import { buildUpdates } from './m11-updates';
import type { Kernel } from './types';

const DEVICE = 'device:dev_01JF00000000000000000000AA';
const READY: UpdateState = { state: 'ready', mode: 'install', version: '1.5.0' };
const closers: (() => void)[] = [];
afterEach(() => {
  for (const close of closers.splice(0).reverse()) close();
});
function folder(): string {
  const dir = tempDir();
  closers.push(() => dir.cleanup());
  return dir.path;
}

function desk(manifest: string | null = JSON.stringify(packageManifest(releaseKey()))) {
  const bridge = fakeHostBridge({
    'update.check': () => READY,
    'update.download': () => READY,
    'update.install': () => ({ ok: true }),
    'update.openDownloadPage': () => ({ ok: true }),
    'update.recovery': () => ({ recovery: null }),
    'update.goBack': () => {
      throw new KodaError('update.no_recovery');
    },
  });
  const resourcesDir = folder();
  if (manifest !== null) writeFileSync(join(resourcesDir, 'build-manifest.json'), manifest);
  const t = openTestCore({}, undefined, {
    ports: { resourcesDir, hostBridge: bridge },
    guards: { scopes: { scopesOf: () => ['read'] } },
  });
  closers.push(() => t.close());
  return {
    ...t,
    client: createInProcessClient(t.core),
    phone: createInProcessClient(t.core, DEVICE),
    asked: () => bridge.calls.filter(({ method }) => method.startsWith('update.')),
    tell: (update: UpdateState) => t.core.hostMessage({ type: 'update.state', update }),
  };
}

it('L29 §3: a screen gets the state now and each new one, and a phone only reads it', async () => {
  const t = desk();
  const stream = await t.phone.updates.status({});
  const next = async () => (await stream.next()).value;
  expect(await next()).toMatchObject({
    type: 'snapshot',
    value: { state: 'idle', mode: 'install' },
  });
  expect(t.tell({ state: 'downloading', mode: 'install', version: '1.5.0', pct: 4 })).toBe(true);
  t.tell(READY);
  expect(await next()).toMatchObject({ type: 'items', items: [{ pct: 4 }, READY] });
  await stream.return?.();
  const late = await t.client.updates.status({});
  expect((await late.next()).value).toMatchObject({ type: 'snapshot', value: READY });
  await late.return?.();
  for (const no of [
    t.phone.updates.check({}),
    t.phone.updates.download({}),
    t.phone.updates.install({ force: true }),
    t.phone.updates.openDownloadPage({}),
    t.phone.updates.recovery({}),
    t.phone.updates.goBack({ version: '1.4.0' }),
  ])
    await expect(no).rejects.toMatchObject({ code: 'rpc.forbidden' });
  expect(t.asked()).toEqual([]);
});

it('L29 §3: main does what a person asks, and its errors come through', async () => {
  const { client, asked } = desk();
  expect((await client.updates.check({ installAnyway: true })).value).toEqual(READY);
  await client.updates.download({});
  await client.updates.install({});
  await client.updates.openDownloadPage({});
  expect(await client.updates.recovery({})).toEqual({ recovery: null });
  await expect(client.updates.goBack({ version: '1.4.0' })).rejects.toMatchObject({
    code: 'update.no_recovery',
  });
  expect(asked().map(({ method, params }) => [method, params])).toEqual([
    ['update.check', { installAnyway: true }],
    ['update.download', {}],
    ['update.install', { force: false }],
    ['update.openDownloadPage', {}],
    ['update.recovery', {}],
    ['update.goBack', { version: '1.4.0' }],
  ]);
});

/** The part over a kernel of the test: only this shows the events of the bus. */
function part(running: number, previousVersion?: string) {
  const { clock, logger } = testKernel();
  const domainBus = createDomainBus();
  const heard: unknown[] = [];
  for (const name of [
    ...(['app.started', 'update.available', 'update.downloaded', 'update.failed'] as const),
  ])
    domainBus.on(name, (event) => heard.push([name, event]));
  const bridge = fakeHostBridge({ 'update.install': () => ({ ok: true }) });
  const updates = buildUpdates(
    {
      ...{ clock, logger, domainBus, feed: { head: () => 7 } },
      facts: previousVersion ? { previousVersion } : {},
      opened: { appVersion: '1.5.0', schemaHead: null },
      ports: {
        resourcesDir: folder(),
        hostBridge: bridge,
        runtime: { platform: 'linux', node: '' },
      },
    } as unknown as Kernel,
    () => ({ runningRuns: running, activeTerminals: 0, activeComputerUse: false }) as Activity,
  );
  const tell = (update: UpdateState) => updates.hostMessage({ type: 'update.state', update });
  return { updates, tell, heard, bridge };
}

it('L29 AC 9: `updates.install` with an active run is refused until a person said yes', async () => {
  const { updates, tell, bridge } = part(2);
  tell(READY);
  await expect(updates.services.install({ force: false })).rejects.toMatchObject({
    code: 'app.runs_active',
    messageRef: { params: { count: 2 } },
  });
  expect(bridge.calls).toEqual([]);
  await updates.services.install({ force: true });
  expect(bridge.calls).toEqual([{ method: 'update.install', params: { force: true } }]);
  const idle = part(0);
  idle.tell(READY);
  expect(await idle.updates.services.install({ force: false })).toEqual({
    ...{ value: { ok: true }, changeSeq: 7 },
  });
});

it('L29 §3: an event for each new thing, and none for a check that finds it again', () => {
  const { updates, tell, heard } = part(0, '1.4.0');
  updates.start();
  const page = { notesUrl: 'https://a.example/', pageUrl: 'https://a.example/' };
  const found = { state: 'available', mode: 'notify', version: '1.6.0', ...page } as const;
  const error = new KodaError('update.verify_failed').toJSON();
  for (const update of [
    found,
    { state: 'checking', mode: 'notify' } as const,
    found,
    READY,
    { state: 'error', mode: 'install', error } as const,
    { state: 'error', mode: 'install', stale: true, error } as const,
  ])
    tell(update);
  expect(heard).toEqual([
    ['app.started', { version: '1.5.0', previousVersion: '1.4.0' }],
    ['update.available', { version: '1.6.0', mode: 'notify' }],
    ['update.downloaded', { version: '1.5.0' }],
    ['update.failed', { code: 'update.verify_failed' }],
  ]);
  const first = part(0);
  first.updates.start();
  expect(first.heard).toEqual([['app.started', { version: '1.5.0' }]]);
});

it('L29 §3: the first start of another version knows the one before', () => {
  const dataDir = folder();
  let day = 0;
  const open = (appVersion: string) => {
    // The fake ids follow the clock.
    const clockStart = Date.UTC(2026, 5, ++day);
    const t = openTestCore({ appVersion }, dataDir, { clockStart });
    const { previousVersion } = t.core.boot;
    t.close();
    return previousVersion;
  };
  expect([open('1.4.0'), open('1.4.0'), open('1.5.0'), open('1.5.0')]).toEqual([
    ...[undefined, undefined, '1.4.0', undefined],
  ]);
});

it('L26 §5.10: About has the build of the manifest, and a broken or missing one says so', async () => {
  const about = await desk().client.app.about({});
  expect(about).toMatchObject({
    ...{ commit: 'a'.repeat(40), channel: 'stable', signingTrack: 'signed' },
    ...{ updateMode: 'install', buildDate: expect.any(String) },
  });
  for (const text of [null, '{"commit":"abc","updateMode":"install"}', '{'])
    expect(await desk(text).client.app.about({}), String(text)).toMatchObject({
      ...{ commit: null, channel: 'dev', updateMode: 'off' },
    });
  const off = await desk(null).client.updates.status({});
  expect((await off.next()).value).toMatchObject({ value: { state: 'off', reason: 'dev-build' } });
  await off.return?.();
});

it('R5630: a Core without a desktop answers as a build of the source does', async () => {
  const t = openTestCore();
  closers.push(() => t.close());
  const { updates } = createInProcessClient(t.core);
  const status = await updates.status({});
  expect((await status.next()).value).toMatchObject({
    ...{ type: 'snapshot', value: { state: 'off', reason: 'dev-build' } },
  });
  await status.return?.();
  expect(await updates.recovery({})).toEqual({ recovery: null });
  for (const [answer, code] of [
    [updates.check({}), 'update.off'],
    [updates.download({}), 'update.off'],
    [updates.install({ force: true }), 'update.off'],
    [updates.openDownloadPage({}), 'update.not_available'],
    [updates.goBack({ version: '1.4.0' }), 'update.no_recovery'],
  ] as const)
    await expect(answer).rejects.toMatchObject({ code });
});
