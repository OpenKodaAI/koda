import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { KodaClient } from '@koda/contracts/rpc';
import {
  createInProcessClient,
  fakeHostBridge,
  openTestCore,
  testKeyWrapper,
} from '../api/testing';
import { toKodaError } from '@koda/contracts/errors';
import { MIGRATIONS, migratedTestDb } from '../db/testing';
import { KodaError } from '../kernel';
import { fakeAnchor, tempDir, testKernel } from '../kernel/testing';
import { blobPath, storageLayout } from './layout';
import type { FaultPoint } from './ports';
import { stageNext } from './replace';
import { sealNext } from './seal';

/**
 * Each case boots one or more Cores on a real temp data dir and runs export/import jobs: tens of
 * milliseconds on Linux, seconds on a Windows runner (file I/O and the scanner), so these suites
 * get an explicit timeout instead of the 5 s default.
 */
const SLOW = { timeout: 60_000 };

/** Cores a case opened, closed before the temp dirs go: Windows cannot delete an open database. */
const opened: { close(): void }[] = [];

/** `t` with an idempotent `close`, closed in `afterEach` if the case did not get there. */
function tracked<T extends { close(): void }>(t: T): T {
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    t.close();
  };
  opened.push({ close });
  return { ...t, close };
}

/** A Core on `dir`, with native confirms answered Yes, path grants from `grants`, restarts logged. */
function boot(dir: string, fault?: FaultPoint, host?: ReturnType<typeof fakeHostBridge>) {
  const restarts: string[] = [];
  const t = tracked(
    openTestCore({}, dir, {
      ports: {
        clock: kernel.clock,
        ids: kernel.ids,
        hostBridge: host ?? fakeHostBridge({ 'os.confirm': () => ({ confirmed: true }) }),
        ...(host
          ? {
              runtime: { platform: 'darwin' as const, node: process.versions.node },
              keyWrapper: testKeyWrapper(),
            }
          : {}),
      },
      storage: {
        restart: { request: (reason) => restarts.push(reason) },
        paths: {
          redeem(token) {
            const path = grants.get(token);
            if (!path) throw new KodaError('path.grant_invalid');
            return { path, kind: 'file' };
          },
        },
        osTmpDir: tmp.path,
        ...(fault ? { fault } : {}),
      },
    }),
  );
  return { t, client: createInProcessClient(t.core), restarts };
}

/** Runs the queued job to its end and returns its last snapshot. */
async function finish(client: KodaClient, jobId: string) {
  kernel.clock.advance(0);
  let status = '';
  for await (const frame of await client.jobs.watch({ jobId })) {
    if (frame.type === 'snapshot') status = frame.value.status;
  }
  return status;
}

function readMeta(conn: Database.Database, key: string): unknown {
  const row = conn.prepare('select value from kernel_meta where key = ?').pluck().get(key);
  return typeof row === 'string' ? JSON.parse(row) : row;
}

function meta(dir: string, key: string): unknown {
  const conn = new Database(join(dir, 'koda.db'), { readonly: true });
  try {
    return readMeta(conn, key);
  } finally {
    conn.close();
  }
}

const grants = new Map<string, string>();
const grant = (path: string) => {
  const token = createHash('sha256').update(path).digest('base64url').slice(0, 22);
  grants.set(token, path);
  return token;
};
/** One kernel across "restarts": ids and time continue as they would on a real machine. */
let kernel: ReturnType<typeof testKernel>;
let data: ReturnType<typeof tempDir>;
let tmp: ReturnType<typeof tempDir>;
let out: ReturnType<typeof tempDir>;

beforeEach(() => {
  kernel = testKernel();
  data = tempDir();
  tmp = tempDir();
  out = tempDir();
  grants.clear();
});
afterEach(() => {
  for (const t of opened.splice(0)) t.close();
  data.cleanup();
  tmp.cleanup();
  out.cleanup();
});

const crash =
  (at: string): FaultPoint =>
  (point) => {
    if (point === at) throw new KodaError('core.internal', { detail: point, retryable: false });
  };

describe('restore (L02 §4.4, §5.8)', SLOW, () => {
  async function backupThenChange(fault?: FaultPoint) {
    const a = boot(data.path, fault);
    a.t.core.settings.set('agentLocale', 'pt-BR', 'system');
    const { value } = await a.client.storage.backup({});
    expect(await finish(a.client, value.jobId)).toBe('done');
    a.t.core.settings.set('agentLocale', 'en', 'system');
    const { items } = await a.client.storage.listBackups({});
    const manual = items.find((b) => b.kind === 'manual');
    if (!manual) throw new Error('no manual backup');
    return { a, backupId: manual.id };
  }

  it('L02 AC 21: restore commits through the marker; the next boot runs the backup', async () => {
    const { a, backupId } = await backupThenChange();
    const epoch = meta(data.path, 'data.epoch');
    await a.client.storage.restore({ backupId, confirm: 'restore' });
    expect(a.restarts).toEqual(['restore']);
    a.t.close();
    const b = boot(data.path);
    expect(b.t.core.settings.get('agentLocale')).toBe('pt-BR');
    expect(existsSync(storageLayout(data.path).next)).toBe(false);
    b.t.close();
    expect(meta(data.path, 'data.epoch')).not.toBe(epoch);
    const kinds = await listKinds();
    expect(kinds).toContain('pre-restore');
  });

  for (const point of ['replace.afterStaging', 'replace.afterSealing']) {
    it(`L02 AC 21: a crash at ${point} boots the old database and leaves no koda.db.next`, async () => {
      const { a, backupId } = await backupThenChange(crash(point));
      const epoch = meta(data.path, 'data.epoch');
      const error = await a.client.storage
        .restore({ backupId, confirm: 'restore' })
        .catch((e: unknown) => toKodaError(e));
      expect(error).toBeInstanceOf(KodaError);
      expect(a.restarts).toEqual([]);
      a.t.close();
      const b = boot(data.path);
      expect(b.t.core.settings.get('agentLocale')).toBe('en');
      expect(existsSync(storageLayout(data.path).next)).toBe(false);
      b.t.close();
      expect(meta(data.path, 'data.epoch')).toBe(epoch);
    });
  }

  it('L02 AC 21: a crash after the commit marker boots the restored database', async () => {
    const { a, backupId } = await backupThenChange(crash('replace.afterRename'));
    await a.client.storage.restore({ backupId, confirm: 'restore' }).catch(() => undefined);
    a.t.close();
    const b = boot(data.path);
    expect(b.t.core.settings.get('agentLocale')).toBe('pt-BR');
    expect(existsSync(storageLayout(data.path).replaceMarker)).toBe(false);
    b.t.close();
  });

  it('L02 AC 21: a backup older than kernel_m1 (no jobs table) restores and migrates at boot', async () => {
    // Review M1 #6: sealing touched `jobs` unconditionally and failed on the oldest heads.
    const old = migratedTestDb({ migrations: MIGRATIONS.slice(0, 1) });
    old.db.conn
      .prepare(
        "insert into settings (key, value, updated_at, updated_by) values ('agentLocale', '\"pt-BR\"', 1, 'system')",
      )
      .run();
    old.db.close();
    const a = boot(data.path);
    a.t.core.settings.set('agentLocale', 'en', 'system');
    const manual = storageLayout(data.path).manual;
    mkdirSync(manual, { recursive: true });
    copyFileSync(old.file, join(manual, 'manual-20250101T000000000Z.db'));
    old.close();
    const { items } = await a.client.storage.listBackups({});
    const backup = items.find((b) => b.schemaHead === MIGRATIONS[0]?.id);
    if (!backup) throw new Error('no old backup');
    await a.client.storage.restore({ backupId: backup.id, confirm: 'restore' });
    expect(a.restarts).toEqual(['restore']);
    a.t.close();
    const b = boot(data.path);
    expect(b.t.core.settings.get('agentLocale')).toBe('pt-BR');
    b.t.close();
    const kinds = await listKinds();
    expect(kinds.filter((k) => k === 'pre-restore')).toHaveLength(1);
  });

  async function listKinds() {
    const c = boot(data.path);
    const { items } = await c.client.storage.listBackups({});
    c.t.close();
    return items.map((b) => b.kind);
  }
});

describe('export → import (L02 §5.10)', SLOW, () => {
  const BLOB = 'attachment bytes';
  const hex = createHash('sha256').update(BLOB).digest('hex');
  const pending = 'uncommitted bytes';
  const pendingHex = createHash('sha256').update(pending).digest('hex');

  /** A source data dir with a setting, a blob (row, ref, file) and an agent workspace file. */
  async function exported(includeWorkspaceFiles = true) {
    const src = tempDir();
    const ws = join(src.path, 'workspace');
    const s = boot(src.path);
    s.t.core.settings.set('agentLocale', 'pt-BR', 'system');
    s.t.core.settings.set('workspaceFolder', ws, 'system');
    const conn = new Database(join(src.path, 'koda.db'));
    for (const [digest, contents, kind, id] of [
      [hex, BLOB, 'attachment', 'msg_01JM0CK0000000000000000001:0'],
      [pendingHex, pending, 'upload', 'upl_1'],
    ] as const) {
      const file = blobPath(storageLayout(src.path), digest);
      mkdirSync(join(file, '..'), { recursive: true });
      writeFileSync(file, contents);
      conn
        .prepare(
          "insert into blobs (id, size_bytes, mime, created_at) values (?, ?, 'text/plain', 1)",
        )
        .run(`blb_${digest}`, contents.length);
      conn.prepare('insert into blob_refs values (?, ?, ?, 1)').run(`blb_${digest}`, kind, id);
    }
    conn.close();
    mkdirSync(join(ws, 'agents', 'scout'), { recursive: true });
    writeFileSync(join(ws, 'agents', 'scout', 'AGENT.md'), '# scout');
    const zip = join(out.path, 'export.zip');
    const { value } = await s.client.storage.export({
      destination: grant(zip),
      includeWorkspaceFiles,
    });
    expect(await finish(s.client, value.jobId)).toBe('done');
    s.t.close();
    src.cleanup();
    return zip;
  }

  async function inspectAndImport(fault?: FaultPoint) {
    const zip = await exported();
    const a = boot(data.path, fault);
    const ws = join(data.path, 'ws-dest');
    a.t.core.settings.set('workspaceFolder', ws, 'system');
    a.t.core.settings.set('agentLocale', 'en', 'system');
    const { value: inspected } = await a.client.storage.inspectImport({ archive: grant(zip) });
    const { value } = await a.client.storage.import({
      archiveId: inspected.archiveId,
      confirm: 'replace',
    });
    const status = await finish(a.client, value.jobId);
    return { a, status, ws };
  }

  it('L02 AC 13: an exported archive imports into a fresh data dir with the same rows', async () => {
    const { a, status, ws } = await inspectAndImport();
    expect(status).toBe('done');
    expect(a.restarts).toEqual(['import']);
    const instance = meta(data.path, 'instance.id');
    a.t.close();
    const b = boot(data.path);
    expect(b.t.core.settings.get('agentLocale')).toBe('pt-BR');
    const report = await b.client.storage.lastImportReport({});
    expect(report).not.toBeNull();
    b.t.close();
    // L02 AC 39: machine-local keys are this machine's, not the archive's.
    expect(meta(data.path, 'instance.id')).toBe(instance);
    expect(meta(data.path, 'backup.lastAt')).toBeUndefined();
    const file = blobPath(storageLayout(data.path), hex);
    expect(readFileSync(file, 'utf8')).toBe(BLOB);
    expect(existsSync(blobPath(storageLayout(data.path), pendingHex))).toBe(false);
    const imported = join(ws, 'agents', 'scout', 'AGENT.md');
    expect(readFileSync(imported, 'utf8')).toBe('# scout');
    if (process.platform !== 'win32') expect(statSync(imported).mode & 0o777).toBe(0o644);
  });

  for (const point of ['replace.afterStaging', 'replace.afterSealing']) {
    it(`L02 AC 21: an import killed at ${point} boots the old database`, async () => {
      const { a, status } = await inspectAndImport(crash(point));
      expect(status).toBe('failed');
      expect(a.restarts).toEqual([]);
      a.t.close();
      const b = boot(data.path);
      expect(b.t.core.settings.get('agentLocale')).toBe('en');
      expect(existsSync(storageLayout(data.path).next)).toBe(false);
      expect(await b.client.storage.lastImportReport({})).toBeNull();
      b.t.close();
    });
  }

  it('L02 AC 13: a symlink in the target workspace never carries an imported file outside it', async () => {
    // Review M1 #12: mkdir -p and open() followed an existing link out of <workspace>/agents.
    const zip = await exported();
    const a = boot(data.path);
    const ws = join(data.path, 'ws-dest');
    const outside = join(out.path, 'outside');
    mkdirSync(join(ws, 'agents'), { recursive: true });
    mkdirSync(outside);
    // A junction on Windows: a directory link that needs no symlink privilege.
    symlinkSync(outside, join(ws, 'agents', 'scout'), 'junction');
    a.t.core.settings.set('workspaceFolder', ws, 'system');
    const { value: inspected } = await a.client.storage.inspectImport({ archive: grant(zip) });
    const { value } = await a.client.storage.import({
      archiveId: inspected.archiveId,
      confirm: 'replace',
    });
    expect(await finish(a.client, value.jobId)).toBe('done');
    a.t.close();
    expect(existsSync(join(outside, 'AGENT.md'))).toBe(false);
    const b = boot(data.path);
    const report = await b.client.storage.lastImportReport({});
    b.t.close();
    expect(report?.disabled).toContainEqual({
      kind: 'workspace_file',
      id: 'scout/AGENT.md',
      labelKey: 'storage.import.file_skipped',
    });
  });

  it('L02 AC 21: an import killed after the marker boots the imported database', async () => {
    const { a } = await inspectAndImport(crash('replace.afterRename'));
    a.t.close();
    const b = boot(data.path);
    expect(b.t.core.settings.get('agentLocale')).toBe('pt-BR');
    expect(await b.client.storage.lastImportReport({})).not.toBeNull();
    expect(existsSync(storageLayout(data.path).next)).toBe(false);
    b.t.close();
  });
});

describe('sealing another data directory (L02 §4.4 steps 6 and 8)', SLOW, () => {
  it('discards foreign metadata on an older head without the covered-row sanitizer', () => {
    const old = migratedTestDb({ migrations: MIGRATIONS.slice(0, 1) });
    const layout = storageLayout(data.path);
    try {
      old.db.conn.exec(`
        insert or replace into kernel_meta (key, value, updated_at) values
          ('guardrail.anchor', '{"clear":{"reset":"foreign"}}', 1),
          ('guardrail.legacySealDone', 'true', 1),
          ('vault.unlockAttempts', '[1]', 1),
          ('import.lastReport', '{"source":"foreign"}', 1);
      `);
      old.db.close();
      stageNext(layout, old.file);
    } finally {
      old.close();
    }
    sealNext(layout, kernel, { source: 'import', instanceId: kernel.ids.ulid(), sanitizers: [] });
    const conn = new Database(layout.next, { readonly: true });
    try {
      for (const key of ['guardrail.anchor', 'guardrail.legacySealDone', 'vault.unlockAttempts']) {
        expect(readMeta(conn, key)).toBeUndefined();
      }
      expect(readMeta(conn, 'import.lastReport')).toMatchObject({ source: 'import' });
    } finally {
      conn.close();
    }
  });

  async function stageForeign(source: 'import' | 'restore', target: ReturnType<typeof boot>) {
    const dir = join(out.path, 'foreign');
    const from = boot(dir);
    await expect.poll(() => meta(dir, 'guardrail.legacySealDone')).toBe(true);
    expect(meta(dir, 'instance.id')).not.toBe(meta(data.path, 'instance.id'));
    from.t.core.settings.set('agentLocale', 'pt-BR', 'system');
    from.t.core.db.write((tx) => {
      tx.conn.exec(`
        update guardrail_state set kill_engaged = 1, engaged_at = 1, engaged_by = 'system',
          epoch = 7, row_versions = '{"unsandboxed_targets":{"local":7}}' where id = 1;
        insert into guardrail_narrowings (tbl, row_key, col, value, at, by)
          values ('unsandboxed_targets','local','allow_unsandboxed','0',4,'system');
        insert into media_allowlist (host, source, added_at) values ('untrusted.invalid', 'user', 1);
        update kernel_meta set value = '41' where key = 'boot.count';
        insert or replace into kernel_meta (key, value, updated_at)
          values ('backup.lastAt', '"2020-01-01T00:00:00.000Z"', 1),
                 ('recount.lastAt', '"2020-01-01T00:00:00.000Z"', 1);
      `);
    });
    if (source === 'restore') {
      from.t.close();
      const manual = storageLayout(data.path).manual;
      mkdirSync(manual, { recursive: true });
      copyFileSync(storageLayout(dir).db, join(manual, 'manual-20250101T000000000Z.db'));
      const { items } = await target.client.storage.listBackups({});
      const backup = items.find((b) => b.kind === 'manual');
      if (!backup) throw new Error('no foreign backup');
      await target.client.storage.restore({ backupId: backup.id, confirm: 'restore' });
      return 'done';
    }
    const archive = join(out.path, 'foreign.zip');
    const exported = await from.client.storage.export({
      destination: grant(archive),
      includeWorkspaceFiles: false,
    });
    expect(await finish(from.client, exported.value.jobId)).toBe('done');
    from.t.close();
    const checked = await target.client.storage.inspectImport({ archive: grant(archive) });
    const imported = await target.client.storage.import({
      archiveId: checked.value.archiveId,
      confirm: 'replace',
    });
    return finish(target.client, imported.value.jobId);
  }

  function keychain() {
    const anchor = fakeAnchor();
    const writes: string[] = [];
    const reads: string[] = [];
    let fail = false;
    const host = fakeHostBridge({
      'os.confirm': () => ({ confirmed: true }),
      'vault.anchorRead': ({ instanceId }) => {
        reads.push(instanceId);
        return anchor.read();
      },
      'vault.anchorWrite': ({ instanceId, anchor: value }) => {
        writes.push(instanceId);
        if (fail) throw new KodaError('vault.locked', { params: { reason: 'anchor_unavailable' } });
        return anchor.write(value);
      },
    });
    return {
      host,
      anchor,
      reads,
      writes,
      failWrites: () => {
        fail = true;
      },
    };
  }

  it.each(['import', 'restore'] as const)(
    'L02 AC 36, L02 AC 39 macOS: %s stages a pending reset for the local instance',
    async (source) => {
      const mac = keychain();
      const target = boot(data.path, undefined, mac.host);
      await expect.poll(() => meta(data.path, 'guardrail.legacySealDone')).toBe(true);
      const instance = meta(data.path, 'instance.id');
      const initial = JSON.parse(mac.anchor.value ?? '{}') as { stateHash: string };
      expect(mac.writes.length).toBeGreaterThan(0);
      expect(new Set(mac.writes)).toEqual(new Set([instance]));
      mac.writes.length = 0;
      expect(await stageForeign(source, target)).toBe('done');
      expect(mac.writes).toEqual([instance]);
      const conn = new Database(storageLayout(data.path).next, { readonly: true });
      try {
        const epoch = readMeta(conn, 'data.epoch');
        expect(readMeta(conn, 'instance.id')).toBe(instance);
        expect(readMeta(conn, 'guardrail.anchor')).toBeUndefined();
        expect(readMeta(conn, 'boot.count')).toBeUndefined();
        expect(readMeta(conn, 'backup.lastAt')).toBeUndefined();
        expect(conn.prepare('select count(*) from guardrail_narrowings').pluck().get()).toBe(0);
        const stateHash = createHash('sha256').update('[1,1,"system",0,"{}",0]').digest('hex');
        expect(JSON.parse(mac.anchor.value ?? '{}')).toMatchObject({
          stateHash: initial.stateHash,
          pending: { epoch: 0, reset: epoch, stateHash },
        });
      } finally {
        conn.close();
      }
      target.t.close();
      mac.reads.length = 0;
      const current = boot(data.path, undefined, mac.host);
      await activate(current);
      expect(mac.reads.at(-1)).toBe(instance);
      expect((await current.client.guardrails.state({})).integrity).toEqual({
        anchorUnconfirmed: null,
        reviewPending: false,
        resets: [],
      });
      expect(JSON.parse(mac.anchor.value ?? '{}')).not.toHaveProperty('pending');
      expect(meta(data.path, 'boot.count')).toBe(1);
      expect(meta(data.path, 'backup.lastAt')).toBeUndefined();
    },
  );

  it.each(['import', 'restore'] as const)(
    'L02 AC 36 macOS: a failed anchor write aborts the %s before the swap',
    async (source) => {
      const mac = keychain();
      const target = boot(data.path, undefined, mac.host);
      await expect.poll(() => meta(data.path, 'guardrail.legacySealDone')).toBe(true);
      const instance = meta(data.path, 'instance.id');
      const epoch = meta(data.path, 'data.epoch');
      target.t.core.settings.set('agentLocale', 'en', 'system');
      expect(mac.writes.length).toBeGreaterThan(0);
      expect(new Set(mac.writes)).toEqual(new Set([instance]));
      mac.writes.length = 0;
      const initial = mac.anchor.value;
      mac.failWrites();
      const status = await stageForeign(source, target).catch(() => 'failed');
      expect(mac.writes).toEqual([instance]);
      expect(status).not.toBe('done');
      expect(target.restarts).toEqual([]);
      expect(existsSync(storageLayout(data.path).replaceMarker)).toBe(false);
      expect(mac.anchor.value).toBe(initial);
      target.t.close();
      const current = boot(data.path, undefined, mac.host);
      expect(current.t.core.settings.get('agentLocale')).toBe('en');
      expect(meta(data.path, 'data.epoch')).toBe(epoch);
    },
  );

  async function activate(target: ReturnType<typeof boot>) {
    await target.client.vault.setup({ method: 'passphrase', passphrase: 'restore fixture phrase' });
    await expect
      .poll(() => target.t.core.db.conn.prepare('select mac from guardrail_state').pluck().get())
      .toMatch(/^vk_/);
  }

  it('L02 AC 36 macOS: the old Core cannot displace a committed pending reset', async () => {
    const mac = keychain();
    const target = boot(data.path, undefined, mac.host);
    await activate(target);
    expect(await stageForeign('restore', target)).toBe('done');
    const pending = mac.anchor.value;
    await expect(
      target.client.settings.set({ key: 'guardrails.denylistExtra', value: ['~/keep'] }),
    ).rejects.toMatchObject({ code: 'data.replaced' });
    expect(mac.anchor.value).toBe(pending);
  });

  it('L02 AC 36 macOS: a failure before the swap leaves the old signed state usable', async () => {
    const mac = keychain();
    const target = boot(data.path, crash('replace.afterSealing'), mac.host);
    await activate(target);
    const before = JSON.parse(mac.anchor.value ?? '{}') as { stateHash: string };
    await expect(stageForeign('restore', target)).rejects.toMatchObject({ code: 'core.internal' });
    expect(JSON.parse(mac.anchor.value ?? '{}')).toMatchObject({
      stateHash: before.stateHash,
      pending: { epoch: 0, reset: expect.any(String) },
    });
    target.t.close();
    const current = boot(data.path, undefined, mac.host);
    await current.client.vault.unlock({ passphrase: 'restore fixture phrase' });
    await current.client.settings.set({ key: 'guardrails.denylistExtra', value: ['~/keep'] });
    expect((await current.client.guardrails.state({})).integrity).toEqual({
      anchorUnconfirmed: null,
      reviewPending: false,
      resets: [],
    });
  });

  function verifyStaged() {
    const conn = new Database(storageLayout(data.path).next, { readonly: true });
    try {
      const epoch = readMeta(conn, 'data.epoch');
      expect(epoch).toEqual(expect.any(String));
      expect(epoch).not.toBe(meta(data.path, 'data.epoch'));
      expect(readMeta(conn, 'instance.id')).toBe(meta(data.path, 'instance.id'));
      for (const key of ['boot.count', 'backup.lastAt', 'recount.lastAt']) {
        expect(readMeta(conn, key)).toBeUndefined();
      }
      expect(conn.prepare('select * from guardrail_state where id = 1').get()).toMatchObject({
        kill_engaged: 1,
        engaged_at: 1,
        engaged_by: 'system',
        epoch: 0,
        row_versions: '{}',
        review_pending: 0,
        mac: 'unsigned',
      });
      expect(conn.prepare('select count(*) from guardrail_narrowings').pluck().get()).toBe(0);
      expect(
        conn.prepare("select count(*) from media_allowlist where source = 'user'").pluck().get(),
      ).toBe(0);
      expect(
        conn.prepare("select count(*) from media_allowlist where source = 'default'").pluck().get(),
      ).toBeGreaterThan(0);
      // The L03 §5.14 encoding of the known sealed row, computed independently of the sanitizer.
      const stateHash = createHash('sha256').update('[1,1,"system",0,"{}",0]').digest('hex');
      expect(readMeta(conn, 'guardrail.legacySealDone')).toBe(true);
      expect(readMeta(conn, 'guardrail.anchor')).toEqual({
        clear: { v: 1, epoch: 0, reset: epoch, stateHash },
      });
      return epoch;
    } finally {
      conn.close();
    }
  }

  it.each(['import', 'restore'] as const)(
    '%s seals the staged database without touching the current anchor',
    async (source) => {
      const target = boot(data.path);
      await expect.poll(() => meta(data.path, 'guardrail.legacySealDone')).toBe(true);
      const instance = meta(data.path, 'instance.id');
      const before = meta(data.path, 'guardrail.anchor');
      expect(before).toMatchObject({ clear: { reset: meta(data.path, 'data.epoch') } });
      expect(await stageForeign(source, target)).toBe('done');
      expect(target.restarts).toEqual([source]);
      const epoch = verifyStaged();
      expect(meta(data.path, 'guardrail.anchor')).toEqual(before);
      target.t.close();
      const restarted = boot(data.path);
      expect(restarted.t.core.settings.get('agentLocale')).toBe('pt-BR');
      expect(meta(data.path, 'instance.id')).toBe(instance);
      expect(meta(data.path, 'data.epoch')).toBe(epoch);
      expect(meta(data.path, 'boot.count')).toBe(1);
      expect(meta(data.path, 'backup.lastAt')).toBeUndefined();
    },
  );
});

describe('one replacement at a time (L02 §4.4; review M1 #7)', SLOW, () => {
  /** A fault point that holds the import at `replace.afterStaging` until released. */
  function gate() {
    let release!: () => void;
    let reached!: () => void;
    const atGate = new Promise<void>((r) => (reached = r));
    const fault: FaultPoint = (point) => {
      if (point !== 'replace.afterStaging') return undefined;
      reached();
      return new Promise<void>((r) => (release = r));
    };
    return { fault, atGate, release: () => release() };
  }

  /** A source archive, a backup of the target, and an import held at the gate. */
  async function heldImport() {
    const src = tempDir();
    const s = boot(src.path);
    s.t.core.settings.set('agentLocale', 'pt-BR', 'system');
    const zip = join(out.path, 'export.zip');
    const { value: exp } = await s.client.storage.export({ destination: grant(zip) });
    expect(await finish(s.client, exp.jobId)).toBe('done');
    s.t.close();
    src.cleanup();

    const g = gate();
    const a = boot(data.path, g.fault);
    const { value: backup } = await a.client.storage.backup({});
    expect(await finish(a.client, backup.jobId)).toBe('done');
    const { items } = await a.client.storage.listBackups({});
    const backupId = items[0]?.id ?? '';
    const { value: inspected } = await a.client.storage.inspectImport({ archive: grant(zip) });
    const { value } = await a.client.storage.import({
      archiveId: inspected.archiveId,
      confirm: 'replace',
    });
    const done = finish(a.client, value.jobId);
    await g.atGate;
    return { a, g, backupId, done };
  }

  it('a restore while an import runs, or while its marker waits, fails storage.busy (not retryable)', async () => {
    const { a, g, backupId, done } = await heldImport();
    const during = await a.client.storage
      .restore({ backupId, confirm: 'restore' })
      .catch((e: unknown) => toKodaError(e));
    expect(during).toMatchObject({ code: 'storage.busy', retryable: false });
    g.release();
    expect(await done).toBe('done');
    const after = await a.client.storage
      .restore({ backupId, confirm: 'restore' })
      .catch((e: unknown) => toKodaError(e));
    expect(after).toMatchObject({ code: 'storage.busy', retryable: false });
    expect(a.restarts).toEqual(['import']);
    a.t.close();
    const b = boot(data.path);
    expect(b.t.core.settings.get('agentLocale')).toBe('pt-BR');
    b.t.close();
  });

  it('a wipe waits for the import in flight, then supersedes it', async () => {
    const { a, g, done } = await heldImport();
    let wiped = false;
    const wipe = a.client.storage.wipe({ confirm: 'delete-all' }).then(() => (wiped = true));
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
    expect(wiped).toBe(false);
    g.release();
    await wipe;
    void done; // the runner stopped: the import's lease is never completed in this process
    // One request, after the last step: an earlier one would cut the steps of the wipe.
    expect(a.restarts).toEqual(['wipe']);
    const marker = JSON.parse(readFileSync(storageLayout(data.path).replaceMarker, 'utf8')) as {
      op: string;
    };
    expect(marker.op).toBe('wipe');
    a.t.close();
  });
});
