import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RESTORE_REQUEST_FILE } from '@koda/contracts/restore-request';
import { KodaError } from '../../kernel';
import { fakeAnchor, tempDir, testKernel } from '../../kernel/testing';
import { storageLayout } from '../../storage';
import { openCore, openCoreWithRestore, type Core, type CorePorts } from '../compose';
import {
  CLOSED_PROVIDER_BASE,
  createInProcessClient,
  fakeHostBridge,
  fakeOsUser,
  testKeyWrapper,
} from '../testing';

let data: ReturnType<typeof tempDir>;
let kernel: ReturnType<typeof testKernel>;
let core: Core | undefined;
const fixture = 'restore fixture phrase';
beforeEach(() => {
  kernel = testKernel();
  data = tempDir();
});
afterEach(() => {
  core?.close();
  core = undefined;
  data.cleanup();
});

function macHost() {
  const anchor = fakeAnchor();
  let fail = false;
  const writes: string[] = [];
  const bridge = fakeHostBridge({
    'os.confirm': () => ({ confirmed: true }),
    'vault.anchorRead': () => anchor.read(),
    'vault.anchorWrite': ({ instanceId, anchor: value }) => {
      writes.push(instanceId);
      if (fail) throw new KodaError('vault.locked');
      return anchor.write(value);
    },
  });
  return {
    bridge,
    anchor,
    writes,
    fail: () => {
      fail = true;
    },
  };
}

async function open(bridge?: CorePorts['hostBridge']) {
  const config = {
    flavour: 'headless' as const,
    dataDir: data.path,
    coreEpoch: 1,
    appVersion: '9.9.9-test',
    safeMode: false,
    logLevel: 'debug' as const,
  };
  const ports: CorePorts = {
    ...kernel,
    runtime: { platform: bridge ? 'darwin' : 'linux', node: process.versions.node },
    osUser: fakeOsUser({ homeDir: data.path }),
    keyWrapper: testKeyWrapper(),
    network: { testProviderBase: CLOSED_PROVIDER_BASE },
    ...(bridge ? { hostBridge: bridge } : {}),
  };
  core = bridge ? await openCoreWithRestore(config, ports) : openCore(config, ports);
  return {
    db: core.db,
    instance: core.hello('local-desktop').instanceId,
    client: createInProcessClient(core),
  };
}

async function source(bridge?: CorePorts['hostBridge']) {
  const { db, client, instance } = await open(bridge);
  await client.vault.setup({ method: 'passphrase', passphrase: fixture });
  await expect
    .poll(() => db.conn.prepare('select mac from guardrail_state').pluck().get())
    .toMatch(/^vk_/);
  db.conn.exec(`
    insert into mcp_runtimes values('node','22','/foreign/runtime/node',printf('%064x',0),22,0,0,null);
    insert into mcp_servers(id,name,transport,url,auth_kind,enabled,config_hash,consented_hash,created_at,updated_at)
    values ('mcp_01KDY021J00000000000000000','fixture','http','https://example.test/mcp','oauth',1,printf('%064x',0),printf('%064x',0),0,0);
    insert into guardrail_rules (id, effect, matcher, tool_name, status, source, created_by, created_at)
    values ('rul_ask', 'ask', '{"kind":"tool"}', 'read_file', 'active', 'settings', 'local-desktop', 0),
           ('rul_allow', 'allow', '{"kind":"tool"}', 'read_file', 'active', 'settings', 'local-desktop', 0);
  `);
  const layout = storageLayout(data.path);
  mkdirSync(layout.manual, { recursive: true });
  db.conn.prepare('vacuum into ?').run(join(layout.manual, 'manual-20260101T000000000Z.db'));
  db.conn.exec('delete from guardrail_rules');
  core?.close();
  core = undefined;
  kernel.clock.advance(60_000);
  writeFileSync(
    join(data.path, RESTORE_REQUEST_FILE),
    JSON.stringify({
      op: 'restore-latest',
      requestedAt: '2026-12-11T10:00:00.000Z',
    }),
  );
  return { layout, instance };
}

describe('restore from the failed-start dialog', { timeout: 60_000 }, () => {
  it.each(['locked', 'unreadable'] as const)(
    'L03 AC 48 / L02 AC 34: the %s database gets the foreign policy and report',
    async (state) => {
      const { layout, instance } = await source();
      if (state === 'unreadable') writeFileSync(layout.db, 'unreadable test database');
      const restored = await open();
      expect(restored.instance).toBe(instance);
      const { client, db } = restored;
      expect((await client.vault.status({})).state).toBe('locked');
      expect(db.conn.prepare('select enabled,consented_hash from mcp_servers').get()).toEqual({
        enabled: 0,
        consented_hash: null,
      });
      expect(db.conn.prepare('select count(*) from mcp_runtimes').pluck().get()).toBe(0);
      expect(await client.storage.lastImportReport({})).toMatchObject({
        source: 'restore',
        disabled: expect.arrayContaining([
          expect.objectContaining({ kind: 'guardrail_rules', id: 'rul_allow' }),
        ]),
      });
      const rules = db.conn.prepare('select id, mac from guardrail_rules');
      expect(rules.all()).toEqual([{ id: 'rul_ask', mac: 'unsigned' }]);
      await client.vault.unlock({ passphrase: fixture });
      await expect
        .poll(() => rules.all())
        .toEqual([{ id: 'rul_ask', mac: expect.stringMatching(/^vk_/) }]);
      expect((await client.guardrails.state({})).integrity).toEqual({
        anchorUnconfirmed: null,
        reviewPending: false,
        resets: [],
      });
      expect(db.conn.prepare("select name from events where name='row_mac.invalid'").all()).toEqual(
        [],
      );
    },
  );

  it('L01 §3.6: restoring the database preserves the desktop rollback marker and feed sequence', async () => {
    const { bridge } = macHost();
    await source(bridge);
    const path = join(data.path, 'update-state.json');
    const marker = JSON.stringify({ feedSeq: 42, rolledBackFrom: '1.3.0' });
    writeFileSync(path, marker);

    const { client } = await open(bridge);
    expect(await client.storage.lastImportReport({})).toMatchObject({ source: 'restore' });
    expect(readFileSync(path, 'utf8')).toBe(marker);
  });

  it('L02 AC 36 / L03 AC 48: a dialog restore seals the Keychain before activating the backup', async () => {
    const mac = macHost();
    const { instance } = await source(mac.bridge);
    mac.writes.length = 0;
    const { db, client } = await open(mac.bridge);
    expect(mac.writes).toEqual([instance]);
    const raw = db.conn
      .prepare("select value from kernel_meta where key='data.epoch'")
      .pluck()
      .get();
    expect(JSON.parse(mac.anchor.value ?? '{}')).toMatchObject({
      pending: { epoch: 0, reset: JSON.parse(String(raw)) },
    });
    expect(
      db.conn.prepare("select value from kernel_meta where key='guardrail.anchor'").get(),
    ).toBeUndefined();
    await client.vault.unlock({ passphrase: fixture });
    await expect
      .poll(() => db.conn.prepare('select mac from guardrail_state').pluck().get())
      .toMatch(/^vk_/);
    expect((await client.guardrails.state({})).integrity.reviewPending).toBe(false);
    expect(db.conn.prepare("select name from events where name='row_mac.invalid'").all()).toEqual(
      [],
    );
  });

  it('L02 AC 36: a dialog restore preserves an unpromoted commit of the current database', async () => {
    const mac = macHost();
    await source(mac.bridge);
    const current = JSON.parse(mac.anchor.value ?? '{}') as { epoch: number; stateHash: string };
    const previous = JSON.parse(mac.anchor.writes[0] ?? '{}') as Record<string, unknown>;
    await mac.anchor.write(
      JSON.stringify({
        ...previous,
        pending: { epoch: current.epoch, stateHash: current.stateHash },
      }),
    );
    await open(mac.bridge);
    expect(JSON.parse(mac.anchor.value ?? '{}')).toMatchObject({
      epoch: current.epoch,
      stateHash: current.stateHash,
      pending: { epoch: 0, reset: expect.any(String) },
    });
  });

  it('L02 AC 36: a pending bridge write holds the lock through its two-second deadline', async () => {
    const { layout } = await source();
    let signalWrite!: () => void;
    const writeStarted = new Promise<void>((resolve) => (signalWrite = resolve));
    const bridge = fakeHostBridge({
      'vault.anchorRead': () => ({ anchor: null }),
      'vault.anchorWrite': () => {
        signalWrite();
        return new Promise(() => undefined);
      },
    });
    const starting = open(bridge);
    // Staging can outlast a wall-clock poll. The bridge deadline starts at dispatch.
    await Promise.race([writeStarted, starting]);
    kernel.clock.advance(1_999);
    try {
      expect(bridge.calls.at(-1)?.method).toBe('vault.anchorWrite');
      expect(kernel.clock.nextDueIn()).toBe(1);
      await expect(open(bridge)).rejects.toMatchObject({ code: 'core.datadir_locked' });
    } finally {
      // Even a failed lock assertion must let the pending boot release its file handle.
      kernel.clock.advance(1);
      await expect(starting).rejects.toMatchObject({ code: 'vault.locked' });
    }
    expect(existsSync(layout.next)).toBe(false);
    expect(existsSync(layout.replaceMarker)).toBe(false);
    expect((await open()).db.conn.prepare('select id from guardrail_rules').all()).toEqual([]);
  });

  it('L02 AC 36: failed dialog anchor writes consume the request and release the data lock without swapping', async () => {
    const mac = macHost();
    const { layout } = await source(mac.bridge);
    const before = mac.anchor.value;
    mac.fail();
    await expect(open(mac.bridge)).rejects.toMatchObject({ code: 'vault.locked' });
    expect(mac.anchor.value).toBe(before);
    for (const file of [layout.next, layout.replaceMarker, join(data.path, RESTORE_REQUEST_FILE)]) {
      expect(existsSync(file)).toBe(false);
    }
    const { db, client } = await open(mac.bridge);
    expect(db.conn.prepare('select id from guardrail_rules').all()).toEqual([]);
    expect(await client.storage.lastImportReport({})).toBeNull();
  });
});

describe(
  'a restore in the running app with the anchor in the Keychain',
  { timeout: 60_000 },
  () => {
    it('L03 AC 39: the rule comes back signed, and the anchor of the new epoch is written first', async () => {
      const mac = macHost();
      const { client, db } = await open(mac.bridge);
      await client.vault.setup({ method: 'passphrase', passphrase: fixture });
      const { value: rule } = await client.guardrails.createRule({
        rule: { effect: 'allow', matcher: { kind: 'tool' }, toolName: 'read_file' },
      });
      const { manual } = storageLayout(data.path);
      mkdirSync(manual, { recursive: true });
      db.conn.prepare('vacuum into ?').run(join(manual, 'manual-20260101T000000000Z.db'));
      await client.guardrails.deleteRule({ ruleId: rule.id });
      const epoch = db.conn.prepare('select epoch from guardrail_state').pluck();
      const before = epoch.get() as number;
      const [backup] = (await client.storage.listBackups({})).items;
      if (!backup) throw new Error('no backup');
      await client.storage.restore({ backupId: backup.id, confirm: 'restore' });
      core?.close();

      const next = await open(mac.bridge);
      await next.client.vault.unlock({ passphrase: fixture });
      await expect
        .poll(async () => (await next.client.guardrails.rules({})).items.map(({ id }) => id))
        .toEqual([rule.id]);
      const state = next.db.conn.prepare('select epoch from guardrail_state').pluck();
      expect(state.get()).toBe(before + 1);
      const invalid = "select count(*) from events where name = 'row_mac.invalid'";
      expect(next.db.conn.prepare(invalid).pluck().get()).toBe(0);
      expect((await next.client.guardrails.state({})).integrity.anchorUnconfirmed).toBeNull();
    });
  },
);
