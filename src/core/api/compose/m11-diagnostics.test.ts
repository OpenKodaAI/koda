import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { MainToCoreMessage } from '@koda/contracts/host-bridge';
import { KodaError, toIso } from '../../kernel';
import { tempDir } from '../../kernel/testing';
import { createSecretRedactor } from '../log-redaction';
import { createInProcessClient, fakeHostBridge, openTestCore, testKeyWrapper } from '../testing';

const CANARY = 'KODA-CANARY-7f3a9b';
const DSN = 'https://abc123@reports.example.test/7';
const OURS: ReadonlySet<string> = new Set([
  ...['os.confirm', 'os.pickFolder', 'power.cancelAllWakes', 'loginItem.remove'],
]);
const closers: (() => void)[] = [];
afterEach(() => {
  for (const close of closers.splice(0).reverse()) close();
});
function folder(): string {
  const dir = tempDir();
  closers.push(() => dir.cleanup());
  return dir.path;
}

type Handlers = Parameters<typeof fakeHostBridge>[0];
function desk(handlers: Handlers = {}, over: { hostBridge?: undefined; dsn?: string } = {}) {
  const bridge = fakeHostBridge({
    'os.confirm': () => ({ confirmed: true }),
    'loginItem.remove': () => ({ ok: true, enabled: false }) as never,
    'power.cancelAllWakes': () => ({ ok: true, removed: 0 }),
    'crash.uploadStatus': () => ({ queued: 0 }),
    ...handlers,
  });
  const resourcesDir = folder();
  writeFileSync(
    join(resourcesDir, 'build-manifest.json'),
    JSON.stringify({ channel: 'beta', signingTrack: 'signed', crashDefaultDsn: over.dsn }),
  );
  const redactor = createSecretRedactor();
  const restart = { request: vi.fn() };
  const t = openTestCore({}, undefined, {
    storage: { restart },
    ports: {
      ...{ resourcesDir, redactor, keyWrapper: testKeyWrapper() },
      ...('hostBridge' in over ? {} : { hostBridge: bridge }),
    },
  });
  closers.push(() => t.close());
  const outbox = join(t.dataDir, 'crash', 'outbox');
  return {
    ...{ ...t, bridge, redactor, outbox, restart },
    client: createInProcessClient(t.core),
    /** What was asked for the test, without what every start asks. */
    methods: () => bridge.calls.map(({ method }) => method).filter((method) => OURS.has(method)),
    reports: () => (existsSync(outbox) ? readdirSync(outbox) : []),
  };
}
const turnOn = (t: ReturnType<typeof desk>, on: boolean) =>
  t.client.settings.set({ key: 'diagnostics.crashUpload.enabled', value: on });

/** An error of a module that had a message, a tool input and a path in its hands. */
const broken = () =>
  Object.assign(
    new KodaError('db.corrupt', { detail: `/home/ada/${CANARY}`, params: { q: CANARY } }),
    {
      input: { text: CANARY },
    },
  );

it('L29 AC 16: a Core error is one envelope with the code, and nothing of a message, an input or a home folder', async () => {
  const t = desk();
  await turnOn(t, true);
  t.core.crashed(broken());
  const [file = ''] = t.reports();
  const text = readFileSync(join(t.outbox, file), 'utf8');
  expect(t.reports()).toHaveLength(1);
  expect(text).not.toMatch(/KODA-CANARY|\/home\/|ada|koda-test/);
  expect(JSON.parse(text.split('\n')[2] ?? '')).toMatchObject({
    ...{ release: 'koda@9.9.9-test', environment: 'beta-signed' },
    exception: { values: [{ type: 'KodaError', value: 'db.corrupt' }] },
  });
  expect(JSON.stringify(t.sink.records)).not.toContain(CANARY);
});

it('L02 AC 30: with the setting off, the way it is at first, no report is written', async () => {
  const t = desk();
  t.core.crashed(broken());
  expect(existsSync(t.outbox)).toBe(false);
  await turnOn(t, true);
  await turnOn(t, false);
  t.core.crashed(broken());
  expect(t.reports()).toEqual([]);
});

it('L29 §5.9.2: a Core with no desktop writes none, because nobody sends from there', async () => {
  const t = desk({}, { hostBridge: undefined });
  await turnOn(t, true);
  t.core.crashed(broken());
  expect(t.reports()).toEqual([]);
  expect(await t.client.app.crashUploadStatus({})).toEqual({ enabled: true, queued: 0 });
});

it('L29 §3: the state tells the address in force and what main knows of the queue', async () => {
  const sender = { queued: 2, lastSentAt: toIso(0), lastError: { status: 500 } };
  const t = desk({ 'crash.uploadStatus': () => sender }, { dsn: DSN });
  expect(await t.client.app.crashUploadStatus({})).toEqual({
    ...{ enabled: false, endpointHost: 'reports.example.test', ...sender },
  });
  await t.client.settings.set({
    ...{ key: 'diagnostics.crashUpload.endpoint', value: 'https://k@own.example.test:8443/x/1' },
  });
  expect(await t.client.app.crashUploadStatus({})).toMatchObject({
    endpointHost: 'own.example.test:8443',
  });
  const none = desk();
  expect(await none.client.app.crashUploadStatus({})).toEqual({ enabled: false, queued: 0 });
});

it('L29 §5.9.2: the example is a real envelope of this build', async () => {
  const t = desk();
  const { envelope } = await t.client.app.previewCrashEnvelope({});
  const lines = envelope.split('\n');
  expect(lines).toHaveLength(4);
  expect(JSON.parse(lines[2] ?? '')).toMatchObject({ environment: 'beta-signed', tags: {} });
  expect(envelope).not.toMatch(/\/home\/|ada/);
  expect(t.reports()).toEqual([]);
});

it('L29 AC 15: a secret with quotes and lines that came later is not in the copy', async () => {
  const target = folder();
  const t = desk({ 'os.pickFolder': () => ({ path: target }) });
  const logs = join(t.dataDir, 'logs');
  mkdirSync(logs, { recursive: true });
  const secret = '{\n  "type": "service_account",\n  "id": "a\\\\b"\n}';
  const inner = JSON.stringify({ message: `refused ${secret}` });
  const line = JSON.stringify({ msg: 'refused', error: { message: `407 for ${secret}` }, inner });
  writeFileSync(join(logs, `core-${toIso(t.clock.now()).slice(0, 10)}.jsonl`), `${line}\n`);
  t.redactor.addSecret('sec_1', 'Account', 'api-key', secret);
  const { value } = await t.client.app.exportDiagnostics({
    ...{ destination: { pick: true }, includeCrashDumps: false },
  });
  const zip = readFileSync(value.path, 'latin1');
  expect(zip).toContain('"message":"407 for [secret:Account]"');
  expect(zip).not.toContain('service_account');
});

it('L29 AC 15: the copy of a Core has about, the speed and its logs, without a secret that came later', async () => {
  const target = folder();
  const t = desk({ 'os.pickFolder': () => ({ path: target }) });
  const logs = join(t.dataDir, 'logs');
  mkdirSync(logs, { recursive: true });
  const line = JSON.stringify({ msg: 'open', path: '/home/ada/notes', text: CANARY });
  writeFileSync(join(logs, `core-${toIso(t.clock.now()).slice(0, 10)}.jsonl`), `${line}\n`);
  mkdirSync(join(t.dataDir, 'Crashpad', 'pending'), { recursive: true });
  writeFileSync(join(t.dataDir, 'Crashpad', 'pending', 'a.dmp'), 'MDMP');
  // The secret was saved after the line was written.
  t.redactor.addSecret('sec_1', 'Key', 'api-key', CANARY);
  await t.client.diagnostics.mark({ name: 'interactive', atMs: 5 });
  const { value } = await t.client.app.exportDiagnostics({
    destination: { pick: true },
    includeCrashDumps: false,
  });
  expect(value.files).toEqual([
    ...['about.json', 'perf.json', `logs/core-${toIso(t.clock.now()).slice(0, 10)}.jsonl`],
  ]);
  const zip = readFileSync(value.path, 'latin1');
  expect(zip).toContain('"path":"~/notes"');
  expect(zip).toContain('"name": "interactive"');
  expect(zip).toContain('9.9.9-test');
  expect(zip).not.toMatch(/KODA-CANARY|\/home\/ada|MDMP/);
  expect(t.methods()).toEqual(['os.pickFolder']);
});

it('L29 AC 20: the removal of the app ends wakes and login item, and with the wipe the data goes', async () => {
  const t = desk();
  const keep = await t.client.app.prepareRemoval({ wipeData: false, forgetHosts: false });
  expect(keep.value.steps).toEqual([
    { key: 'wake-timers', ok: true },
    { key: 'login-item', ok: true },
  ]);
  expect(t.methods()).toEqual(['os.confirm', 'power.cancelAllWakes', 'loginItem.remove']);
  expect(t.restart.request).not.toHaveBeenCalled();
  writeFileSync(join(t.dataDir, 'vault-extra'), CANARY);
  const wipe = await t.client.app.prepareRemoval({ wipeData: true, forgetHosts: true });
  expect(wipe.value.steps.map(({ key, ok }) => [key, ok])).toEqual([
    ...[
      ['wake-timers', true],
      ['login-item', true],
      ['hosts', true],
      ['secrets', true],
      ['data', true],
    ],
  ]);
  expect(existsSync(join(t.dataDir, 'vault-extra'))).toBe(false);
  // The question of the wipe itself is not asked again.
  expect(t.methods().filter((method) => method === 'os.confirm')).toHaveLength(2);
  expect(t.restart.request).toHaveBeenCalledWith('wipe');
});

it('L01 AC 35: only a client that main announced without a window is not asked', async () => {
  const t = desk({ 'os.confirm': () => ({ confirmed: false }) });
  const attach = (over: object) =>
    t.core.hostMessage({
      ...{ type: 'attachClient', windowId: null, principal: 'local-desktop', clientId: 'gone' },
      ...over,
    } as MainToCoreMessage);
  expect(attach({ windowId: 3, clientId: 'window' })).toBe(false);
  expect(attach({ principal: 'system', clientId: 'main' })).toBe(true);
  expect(attach({})).toBe(true);
  const as = (clientId: string) =>
    createInProcessClient(t.core, 'local-desktop', clientId).app.prepareRemoval({
      ...{ wipeData: false, forgetHosts: false },
    });
  await expect(as('window')).rejects.toMatchObject({ code: 'rpc.cancelled' });
  await expect(as('main')).rejects.toMatchObject({ code: 'rpc.cancelled' });
  expect((await as('gone')).value.steps).toHaveLength(2);
});

it('L29 §3: no device and no other computer can copy, look or remove', async () => {
  const t = desk();
  for (const principal of ['device:dev_1', 'host:hst_1'] as const) {
    const { app } = createInProcessClient(t.core, principal, 'other');
    for (const call of [
      () => app.exportDiagnostics({ destination: { pick: true }, includeCrashDumps: false }),
      () => app.crashUploadStatus({}),
      () => app.previewCrashEnvelope({}),
      () => app.prepareRemoval({ wipeData: true, forgetHosts: true }),
    ])
      await expect(call()).rejects.toMatchObject({ code: 'rpc.forbidden' });
  }
  expect(t.methods()).toEqual([]);
});
