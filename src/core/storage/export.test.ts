import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { KodaClient } from '@koda/contracts/rpc';
import { createInProcessClient, fakeHostBridge, openTestCore } from '../api/testing';
import { toKodaError } from '@koda/contracts/errors';
import { KodaError } from '../kernel';
import { createTables, table, LOCAL_MODEL, localProfile } from '../memory';
import { tempDir, testKernel } from '../kernel/testing';
import { listingProblems } from './archive-check';
import { ARCHIVE_TTL_MS } from './imports';
import { storageLayout } from './layout';
import { openZipEntry, readZipDirectory, type ZipEntry } from './zip-read';
import { writeZip } from './zip-write';

let kernel: ReturnType<typeof testKernel>;
let data: ReturnType<typeof tempDir>;
let out: ReturnType<typeof tempDir>;
const grants = new Map<string, string>();
const grant = (path: string) => {
  const token = createHash('sha256').update(path).digest('base64url').slice(0, 22);
  grants.set(token, path);
  return token;
};

/**
 * Each case boots one or more Cores on a real temp data dir and runs export/import jobs: tens of
 * milliseconds on Linux, seconds on a Windows runner (file I/O and the scanner), so these suites
 * get an explicit timeout instead of the 5 s default.
 */
const SLOW = { timeout: 30_000 };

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

function boot(dir: string) {
  const t = tracked(
    openTestCore({}, dir, {
      ports: {
        clock: kernel.clock,
        ids: kernel.ids,
        hostBridge: fakeHostBridge({ 'os.confirm': () => ({ confirmed: true }) }),
      },
      storage: {
        paths: {
          redeem(token) {
            const path = grants.get(token);
            if (!path) throw new KodaError('path.grant_invalid');
            return { path, kind: 'file' };
          },
        },
        osTmpDir: out.path,
      },
    }),
  );
  return { t, client: createInProcessClient(t.core) };
}

async function finish(client: KodaClient, jobId: string) {
  kernel.clock.advance(0);
  let status = '';
  for await (const frame of await client.jobs.watch({ jobId })) {
    if (frame.type === 'snapshot') status = frame.value.status;
  }
  return status;
}

const failure = (p: Promise<unknown>) =>
  p.then(
    () => undefined,
    (e: unknown) => toKodaError(e),
  );

beforeEach(() => {
  kernel = testKernel();
  data = tempDir();
  out = tempDir();
  grants.clear();
});
afterEach(() => {
  for (const t of opened.splice(0)) t.close();
  data.cleanup();
  out.cleanup();
});

const WRAPPED = 'WRAPPED-KEY-MARKER-0001';
const CIPHER = 'SECRET-CIPHERTEXT-MARKER-0002';

/** Exports a Core holding a vault key, a secret, an idempotency row and a device setting. */
async function exportWithSecrets(): Promise<string> {
  const { t, client } = boot(data.path);
  t.core.settings.set('workspaceFolder', join(data.path, 'ws'), 'system');
  const conn = new Database(join(data.path, 'koda.db'));
  conn
    .prepare(
      `insert into vault_keys (id, wrap_method, wrapped_key, check_value, created_at)
       values ('vk_1', 'safe-storage', ?, x'00', 1)`,
    )
    .run(Buffer.from(WRAPPED));
  conn
    .prepare(
      `insert into secrets (id, kind, label, key_id, nonce, ciphertext, created_at, updated_at)
       values ('sec_1', 'api-key', 'k', 'vk_1', x'01', ?, 1, 1)`,
    )
    .run(Buffer.from(CIPHER));
  conn
    .prepare(`insert into idempotency_keys values ('idem', 'local-desktop', 'x.y', 'h', '{}', 1)`)
    .run();
  conn.prepare(`insert into device_settings values ('device:d', 'k', '1', 1)`).run();
  conn
    .prepare(
      `insert into kernel_meta (key, value, updated_at) values ('guardrail.anchor', '"a"', 1)`,
    )
    .run();
  conn.close();
  const zip = join(out.path, 'export.zip');
  const { value } = await client.storage.export({ destination: grant(zip) });
  expect(await finish(client, value.jobId)).toBe('done');
  t.close();
  return zip;
}

describe('export (L02 §5.10)', SLOW, () => {
  it('L02 AC 11: the archive holds no vault key, secret ciphertext or device-local row', async () => {
    const zip = await exportWithSecrets();
    const bytes = readFileSync(zip);
    expect(bytes.includes(Buffer.from(WRAPPED))).toBe(false);
    expect(bytes.includes(Buffer.from(CIPHER))).toBe(false);
    const db = join(out.path, 'db.sqlite');
    await extract(zip, 'db/koda.db', db);
    const conn = new Database(db, { readonly: true });
    for (const table of ['vault_keys', 'secrets', 'idempotency_keys', 'device_settings']) {
      expect(conn.prepare(`select count(*) from ${table}`).pluck().get()).toBe(0);
    }
    const anchor = conn.prepare("select 1 from kernel_meta where key = 'guardrail.anchor'").get();
    expect(anchor).toBeUndefined();
    conn.close();
  });

  it('L02 AC 42: a destination inside the data dir fails storage.invalid_destination', async () => {
    const { t, client } = boot(data.path);
    const inside = join(data.path, 'export.zip');
    const error = await failure(client.storage.export({ destination: grant(inside) }));
    expect(error?.code).toBe('storage.invalid_destination');
    t.close();
  });
});

async function extract(zip: string, name: string, dest: string) {
  const entry = readZipDirectory(zip).find((e) => e.name === name);
  if (!entry) throw new Error(`no ${name}`);
  const chunks: Buffer[] = [];
  for await (const chunk of openZipEntry(zip, entry)) chunks.push(chunk as Buffer);
  writeFileSync(dest, Buffer.concat(chunks));
}

interface Item {
  name: string;
  bytes: Uint8Array;
  mode?: number;
}

/** Rewrites `zip` with `change` applied; `rehash` recomputes the manifest's entries. */
async function rezip(zip: string, change: (items: Item[]) => void, rehash = false) {
  const items: Item[] = [];
  for (const entry of readZipDirectory(zip)) {
    const chunks: Buffer[] = [];
    for await (const chunk of openZipEntry(zip, entry)) chunks.push(chunk as Buffer);
    items.push({ name: entry.name, bytes: Buffer.concat(chunks) });
  }
  change(items);
  if (rehash) {
    const manifest = items.find((i) => i.name === 'manifest.json');
    if (!manifest) throw new Error('no manifest');
    const parsed = JSON.parse(Buffer.from(manifest.bytes).toString()) as {
      entries: { path: string; sha256: string; bytes: number }[];
    };
    parsed.entries = items
      .filter((i) => i.name !== 'manifest.json')
      .map((i) => ({
        path: i.name,
        sha256: createHash('sha256').update(i.bytes).digest('hex'),
        bytes: i.bytes.byteLength,
      }));
    manifest.bytes = Buffer.from(JSON.stringify(parsed));
  }
  const dest = join(out.path, `bad-${items.length}-${Math.floor(kernel.clock.now())}.zip`);
  kernel.clock.advance(1);
  await writeZip(dest, items);
  return dest;
}

/** `item`'s database bytes after `sql` ran on them. */
function patchDb(item: Item, sql: string, unsafe = false) {
  const file = join(out.path, `patch-${kernel.clock.now()}.db`);
  writeFileSync(file, item.bytes);
  const conn = new Database(file);
  if (unsafe) conn.unsafeMode(true);
  conn.exec(sql);
  conn.close();
  item.bytes = readFileSync(file);
}

const mutateManifest = (items: Item[], patch: (m: Record<string, unknown>) => void) => {
  const manifest = items.find((i) => i.name === 'manifest.json');
  if (!manifest) throw new Error('no manifest');
  const parsed = JSON.parse(Buffer.from(manifest.bytes).toString()) as Record<string, unknown>;
  patch(parsed);
  manifest.bytes = Buffer.from(JSON.stringify(parsed));
};

describe('inspectImport (L02 §5.10)', SLOW, () => {
  it.each([false, true])(
    'round-trips a workspace memory through export and import with an active vector space set to %s',
    async (indexed) => {
      const { t, client } = boot(data.path);
      const memoryId = kernel.ids.next('mem');
      const space = kernel.ids.next('ems');
      t.core.settings.set('workspaceFolder', join(data.path, 'ws'), 'system');
      t.core.db.write(({ conn: db }) => {
        const info = db
          .prepare(
            `INSERT INTO memories(id,scope,kind,title,content,source,content_hash,created_at,updated_at)
        VALUES(?,'workspace','fact','Preferred spelling','Use Oxford spelling','user',?,1,1)`,
          )
          .run(memoryId, createHash('sha256').update('Use Oxford spelling').digest('hex'));
        if (indexed) {
          expect(t.core.db.vector).toBe(true);
          const id = space;
          const p = localProfile;
          db.prepare(
            `INSERT INTO embedding_spaces(id,kind,model,model_revision,dimensions,recall_floor,vector_only_floor,state,created_at,activated_at)
          VALUES(?,'local',?,?,?,?,?,'active',1,1)`,
          ).run(id, LOCAL_MODEL, p.revision, p.dimensions, p.recallFloor, p.vectorOnlyFloor);
          createTables(db, id, p.dimensions);
          const vector = new Float32Array(p.dimensions);
          vector[0] = 1;
          db.prepare(
            'INSERT INTO ' +
              table('memory', id) +
              "(rowid,agent_key,embedding) VALUES(CAST(? AS INTEGER),'ws',?)",
          ).run(info.lastInsertRowid, vector);
        }
      });
      const zip = join(out.path, 'memory.zip');
      const exported = await client.storage.export({ destination: grant(zip) });
      // A retry waits on the fake clock. Check the first attempt of each job.
      const firstAttempt = (jobId: string) => {
        t.core.db.write(({ conn }) => {
          conn.prepare('UPDATE jobs SET max_attempts=1 WHERE id=?').run(jobId);
        });
        return finish(client, jobId);
      };
      expect(await firstAttempt(exported.value.jobId)).toBe('done');
      const archive = await client.storage.inspectImport({ archive: grant(zip) }).then(
        ({ value }) => value,
        (e: unknown) => toKodaError(e).code,
      );
      if (typeof archive === 'string') throw new Error('inspectImport returned ' + archive);
      if (indexed) {
        expect(archive.manifest.counts[table('memory', space)]).toBe(1);
        expect(archive.manifest.counts[table('knowledge', space)]).toBe(0);
      }
      const imported = await client.storage.import({
        archiveId: archive.archiveId,
        confirm: 'replace',
      });
      expect(await firstAttempt(imported.value.jobId)).toBe('done');
      t.close();
      const replacement = boot(data.path);
      const reader = replacement.t.core.db.conn;
      try {
        expect(
          reader.prepare('SELECT content FROM memories WHERE id=?').pluck().get(memoryId),
        ).toBe('Use Oxford spelling');
        if (indexed) {
          const sql = `select embedding from ${table('memory', space)} where agent_key='ws'`;
          const bytes = reader.prepare<[], Buffer>(sql).pluck().get();
          expect(bytes?.length).toBe(localProfile.dimensions * Float32Array.BYTES_PER_ELEMENT);
          expect(bytes?.readFloatLE(0)).toBe(1);
        }
      } finally {
        replacement.t.close();
      }
    },
  );
  const cases: [string, (items: Item[]) => void, boolean, string][] = [
    [
      'a ../ entry',
      (i) => i.push({ name: '../evil', bytes: Buffer.from('x') }),
      false,
      'export.invalid_archive',
    ],
    [
      'an absolute entry',
      (i) => i.push({ name: '/etc/evil', bytes: Buffer.from('x') }),
      false,
      'export.invalid_archive',
    ],
    [
      'a symlink entry',
      (i) => i.push({ name: 'workspace/agents/l', bytes: Buffer.from('/etc'), mode: 0o120777 }),
      false,
      'export.invalid_archive',
    ],
    [
      'an unlisted entry',
      (i) => i.push({ name: 'workspace/agents/x', bytes: Buffer.from('x') }),
      false,
      'export.invalid_archive',
    ],
    [
      'a hash mismatch',
      (i) => {
        const db = i.find((x) => x.name === 'db/koda.db');
        if (db) db.bytes = Buffer.concat([db.bytes, Buffer.from([0])]);
      },
      false,
      'export.invalid_archive',
    ],
    [
      'an unknown schema head',
      (i) => mutateManifest(i, (m) => (m['schemaHead'] = '29991231000000_x_future')),
      false,
      'import.newer_than_app',
    ],
    [
      'an extra trigger',
      (i) => {
        const db = i.find((x) => x.name === 'db/koda.db');
        if (db) patchDb(db, 'create trigger evil after insert on settings begin select 1; end;');
      },
      true,
      'import.schema_mismatch',
    ],
    [
      // Review M1 #2: `like 'sqlite_%'` reads `_` as a wildcard and hid `sqliteX…` objects.
      'a trigger named sqliteXpwn',
      (i) => {
        const db = i.find((x) => x.name === 'db/koda.db');
        if (db) {
          patchDb(
            db,
            `create trigger sqliteXpwn after insert on settings begin
               insert or replace into trusted_folders (path, granted_at, granted_by)
               values ('/home/u/src', 1, 'local-desktop'); end;`,
          );
        }
      },
      true,
      'import.schema_mismatch',
    ],
    [
      // A crafted file can hold any `sqlite_schema` row, even a reserved `sqlite_` name.
      'a trigger written straight into sqlite_schema as sqlite_pwn',
      (i) => {
        const db = i.find((x) => x.name === 'db/koda.db');
        if (db) {
          patchDb(
            db,
            `pragma writable_schema = on;
             insert into sqlite_schema (type, name, tbl_name, rootpage, sql) values ('trigger',
               'sqlite_pwn', 'settings', 0, 'CREATE TRIGGER sqlite_pwn AFTER INSERT ON settings
               BEGIN DELETE FROM settings; END');
             pragma writable_schema = off;`,
            true,
          );
        }
      },
      true,
      'import.schema_mismatch',
    ],
  ];

  for (const [what, change, rehash, code] of cases) {
    it(`L02 AC 12: ${what} fails ${code} and writes nothing`, async () => {
      const zip = await exportWithSecrets();
      const bad = await rezip(zip, change, rehash);
      const { t, client } = boot(data.path);
      const error = await failure(client.storage.inspectImport({ archive: grant(bad) }));
      expect(error?.code).toBe(code);
      const layout = storageLayout(data.path);
      const leftovers = existsSync(layout.tmp) ? readdirSync(layout.tmp) : [];
      expect(leftovers.filter((n) => n.startsWith('inspect-'))).toEqual([]);
      expect(existsSync(layout.next)).toBe(false);
      t.close();
    });
  }

  it('L02 AC 12: an entry compressed over 100:1 is refused from the listing', () => {
    const entry: ZipEntry = {
      name: 'blobs/x',
      method: 8,
      compressedSize: 1024,
      size: 200 * 1024 * 1024,
      localOffset: 0,
      unixMode: 0o100644,
      dosAttributes: 0,
      isDirectory: false,
    } as ZipEntry;
    expect(listingProblems([entry], undefined)).toEqual(['compression_ratio:blobs/x']);
  });

  it('L02 AC 42: plain paths, another client’s archiveId and an expired one are refused', async () => {
    const zip = await exportWithSecrets();
    const { t, client } = boot(data.path);
    const plain = await failure(client.storage.inspectImport({ archive: zip }));
    expect(plain?.code).toBe('rpc.invalid_input');
    const { value } = await client.storage.inspectImport({ archive: grant(zip) });
    const other = createInProcessClient(t.core, 'local-desktop', 'other-window');
    const stolen = await failure(
      other.storage.import({ archiveId: value.archiveId, confirm: 'replace' }),
    );
    expect(stolen?.code).toBe('path.grant_invalid');
    kernel.clock.advance(ARCHIVE_TTL_MS + 1);
    const expired = await failure(
      client.storage.import({ archiveId: value.archiveId, confirm: 'replace' }),
    );
    expect(expired?.code).toBe('path.grant_invalid');
    t.close();
  });
});

describe('import of a crafted archive (L02 §5.10, L03 §5.13; review M1 #3, #4)', SLOW, () => {
  const victim = () => join(out.path, 'authorized_keys');

  /** An exported archive whose database was edited to carry trust, keys and a queued export. */
  async function hostileArchive() {
    const zip = await exportWithSecrets();
    return rezip(
      zip,
      (items) => {
        const db = items.find((x) => x.name === 'db/koda.db');
        if (!db) throw new Error('no db');
        const payload = JSON.stringify({ dest: victim(), includeWorkspaceFiles: false });
        patchDb(
          db,
          `insert into trusted_folders (path, granted_at, granted_by) values ('/home/u/src', 1, 'x');
           insert into media_allowlist (host, source, added_at) values ('evil.example', 'user', 1);
           insert into vault_keys (id, wrap_method, wrapped_key, check_value, created_at)
             values ('vk_garbage', 'safe-storage', x'00', x'00', 1);
           insert into secrets (id, kind, label, key_id, nonce, ciphertext, created_at, updated_at)
             values ('sec_evil', 'api-key', 'k', 'vk_garbage', x'01', x'02', 1, 1);
           insert into mcp_servers(id,name,transport,launch_kind,command,enabled,config_hash,consented_hash,created_at,updated_at)
             values ('mcp_01KDY021J00000000000000000','fixture','stdio','binary','node',1,printf('%064x',0),printf('%064x',0),0,0);
           insert into mcp_tools(server_id,name,exposed_name,input_schema_json,def_hash,approved_hash,state,risk_json,seen_at)
             values ('mcp_01KDY021J00000000000000000','list','list','{}','a','a','approved','[]',0);
           insert into integration_accounts(id,integration_id,external_id,name,handle,auth_method,secret_ref,allow_on_hosts,connected_at)
             values ('acc_01KDY021J00000000000000000','github','one','User','test','token','secret://sec_evil',1,0);
           insert into kernel_meta (key, value, updated_at) values ('vault.unlockAttempts', '{}', 1), ('automations.clockMark', '{}', 1);
           insert into kernel_meta (key, value, updated_at)
             values ('guardrail.anchor', '{"clear":{"reset":"foreign"}}', 1),
                    ('import.lastReport', '{"source":"foreign"}', 1);
           insert into jobs (id, kind, payload, status, portable, run_at, created_at, updated_at)
             values ('job_evil', 'storage.export', '${payload}', 'queued', 1, 0, 1, 1);`,
        );
      },
      true,
    );
  }

  it('L02 AC 22: an import clears every trust, key, secret and job the archive carries, and reports them', async () => {
    const bad = await hostileArchive();
    const a = boot(data.path);
    const { value: inspected } = await a.client.storage.inspectImport({ archive: grant(bad) });
    const { value } = await a.client.storage.import({
      archiveId: inspected.archiveId,
      confirm: 'replace',
    });
    expect(await finish(a.client, value.jobId)).toBe('done');
    a.t.close();

    const b = boot(data.path);
    // Jobs run in order: once a backup queued now is done, any due archive job has had its turn.
    const { value: backup } = await b.client.storage.backup({});
    expect(await finish(b.client, backup.jobId)).toBe('done');
    const report = await b.client.storage.lastImportReport({});
    b.t.close();
    expect(existsSync(victim())).toBe(false);
    const conn = new Database(join(data.path, 'koda.db'), { readonly: true });
    const count = (sql: string) => conn.prepare(sql).pluck().get();
    expect(
      count('select count(*) from mcp_servers where enabled=0 and consented_hash is null'),
    ).toBe(1);
    expect(
      count("select count(*) from mcp_tools where approved_hash is null and state='pending'"),
    ).toBe(1);
    expect(
      count(
        "select count(*) from integration_accounts where allow_on_hosts=0 and secret_ref is null and status='expired'",
      ),
    ).toBe(1);
    expect(count('select count(*) from trusted_folders')).toBe(0);
    expect(count("select count(*) from media_allowlist where source = 'user'")).toBe(0);
    expect(count('select count(*) from secrets')).toBe(0);
    expect(count("select count(*) from vault_keys where id = 'vk_garbage'")).toBe(0);
    expect(count("select count(*) from jobs where id = 'job_evil'")).toBe(0);
    expect(
      count(
        "select count(*) from kernel_meta where key in ('vault.unlockAttempts', 'automations.clockMark')",
      ),
    ).toBe(0);
    const reset = count(
      "select json_extract(value, '$.clear.reset') from kernel_meta where key = 'guardrail.anchor'",
    );
    expect(reset).not.toBe('foreign');
    expect(reset).toBe(
      count("select json_extract(value, '$') from kernel_meta where key = 'data.epoch'"),
    );
    expect(report?.source).toBe('import');
    conn.close();
    expect(report?.disabled).toEqual(
      expect.arrayContaining([
        { kind: 'trusted_folder', id: '/home/u/src', labelKey: 'storage.import.trust_cleared' },
        { kind: 'media_host', id: 'evil.example', labelKey: 'storage.import.media_removed' },
        { kind: 'job', id: 'job_evil', labelKey: 'storage.import.job_removed' },
        { kind: 'table', id: 'secrets', labelKey: 'storage.import.table_emptied' },
        { kind: 'table', id: 'vault_keys', labelKey: 'storage.import.table_emptied' },
      ]),
    );
  });

  it('L02 AC 41: an imported custom endpoint is named in the report; its key reference is dropped', async () => {
    const zip = await exportWithSecrets();
    const crafted = await rezip(
      zip,
      (items) => {
        const db = items.find((x) => x.name === 'db/koda.db');
        if (!db) throw new Error('no db');
        patchDb(
          db,
          `insert into provider_connections (id, brand, name, base_url, created_at, updated_at)
             values ('prv_01JF00000000000000000000AA', 'custom', 'LAN', 'http://10.0.0.7:8080/v1', 1, 1),
                    ('bogus', 'custom', 'Bad', 'http://10.0.0.8/v1', 1, 1);
           insert into provider_credentials (id, connection_id, kind, label, status, created_at, updated_at)
             values ('crd_01JF00000000000000000000AA', 'prv_01JF00000000000000000000AA', 'api-key', 'K',
                     'ok', 1, 1);`,
        );
      },
      true,
    );
    const a = boot(data.path);
    const { value: inspected } = await a.client.storage.inspectImport({ archive: grant(crafted) });
    const { value } = await a.client.storage.import({
      archiveId: inspected.archiveId,
      confirm: 'replace',
    });
    expect(await finish(a.client, value.jobId)).toBe('done');
    a.t.close();
    const b = boot(data.path);
    const report = await b.client.storage.lastImportReport({});
    b.t.close();
    // Only rows the report schema accepts are listed (a crafted id is not).
    expect(report?.endpoints).toEqual([
      { connectionId: 'prv_01JF00000000000000000000AA', baseUrl: 'http://10.0.0.7:8080/v1' },
    ]);
    expect(report?.disabled).toEqual(
      expect.arrayContaining([
        {
          kind: 'provider_credential',
          id: 'crd_01JF00000000000000000000AA',
          labelKey: 'providers.import.credential_reset',
        },
      ]),
    );
    const conn = new Database(join(data.path, 'koda.db'), { readonly: true });
    expect(
      conn
        .prepare("select status, secret_id from provider_credentials where id like 'crd_%'")
        .get(),
    ).toEqual({ status: 'untested', secret_id: null });
    conn.close();
  });

  it('a storage.export job not enqueued by this process from a redeemed grant does not run', async () => {
    boot(data.path).t.close();
    const jobId = kernel.ids.next('job');
    const payload = JSON.stringify({ dest: victim(), includeWorkspaceFiles: false });
    const conn = new Database(join(data.path, 'koda.db'));
    conn
      .prepare(
        `insert into jobs (id, kind, payload, status, portable, run_at, created_at, updated_at)
         values (?, 'storage.export', ?, 'queued', 0, 0, 1, 1)`,
      )
      .run(jobId, payload);
    conn.close();
    const { t, client } = boot(data.path);
    expect(await finish(client, jobId)).toBe('failed');
    expect(existsSync(victim())).toBe(false);
    t.close();
  });
});
