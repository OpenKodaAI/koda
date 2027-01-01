import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  statSync,
  closeSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toKodaError } from '@koda/contracts/errors';
import { meta as procedureMetas } from '@koda/contracts/meta';
import { createInProcessClient, fakeHostBridge, openTestCore } from '../api/testing';
import { createEventCursors, createEventStore } from '../db';
import { migratedTestDb } from '../db/testing';
import { tempDir, testKernel } from '../kernel/testing';
import { WHOLE_FILE_AFTER_START_MS } from './handlers';
import { blobPath, storageLayout } from './layout';
import { pruneKernelTables, RETENTION } from './maintenance';

let kernel: ReturnType<typeof testKernel>;
let tmp: ReturnType<typeof tempDir>;
let free: number | undefined;
const MIB = 1024 * 1024;

function boot(dir: string) {
  const bridge = fakeHostBridge({ 'os.confirm': () => ({ confirmed: true }) });
  const t = openTestCore({}, dir, {
    ports: { clock: kernel.clock, ids: kernel.ids, hostBridge: bridge, freeDiskBytes: () => free },
    storage: { osTmpDir: tmp.path },
  });
  return { t, client: createInProcessClient(t.core), bridge };
}

const failure = (p: Promise<unknown>) =>
  p.then(
    () => undefined,
    (e: unknown) => toKodaError(e),
  );

beforeEach(() => {
  kernel = testKernel();
  tmp = tempDir();
  free = undefined;
});
afterEach(() => tmp.cleanup());

describe('directories (L02 §5.1)', () => {
  it.skipIf(process.platform === 'win32')(
    'L02 AC 1: data dir 0700, koda.db 0600, run temp root outside the data dir with 0700',
    () => {
      const dir = join(tmp.path, 'fresh');
      const { t } = boot(dir);
      expect(statSync(dir).mode & 0o777).toBe(0o700);
      expect(statSync(join(dir, 'koda.db')).mode & 0o777).toBe(0o600);
      const [runTemp = '', ...more] = readdirSync(tmp.path).filter((name) => name !== 'fresh');
      expect([runTemp, more]).toEqual([expect.stringMatching(/^koda-[0-9a-f]{12}$/), []]);
      expect(statSync(join(tmp.path, runTemp)).mode & 0o777).toBe(0o700);
      t.close();
    },
  );
});

describe('disk guard (L02 §5.12)', () => {
  /** Lets the time go on and waits until the free space was looked at. */
  async function passOf(t: ReturnType<typeof boot>['t'], ms: number) {
    kernel.clock.advance(ms);
    await expect
      .poll(() =>
        t.core.db.conn
          .prepare("select count(*) from jobs where kind = 'storage.disk' and run_at > ?")
          .pluck()
          .get(kernel.clock.now()),
      )
      .toBe(1);
  }

  it('a disk that is almost full is told once per day', async () => {
    const { t } = boot(join(tmp.path, 'data'));
    const told = () =>
      t.core.db.conn
        .prepare("select payload from events where name = 'storage.disk_low'")
        .pluck()
        .all();
    const pass = (ms: number) => passOf(t, ms);
    free = 5_000 * MIB;
    await pass(60_000);
    expect(told()).toEqual([]);
    free = 900 * MIB;
    await pass(600_000);
    await pass(600_000);
    expect(told()).toEqual([JSON.stringify({ freeBytes: 900 * MIB })]);
    await pass(86_400_000);
    expect(told()).toHaveLength(2);
    t.close();
  });

  it('R5401: tells that there is space again, and then a full disk is news at once', async () => {
    const { t } = boot(join(tmp.path, 'data'));
    const told = () =>
      t.core.db.conn
        .prepare("select name from events where name like 'storage.disk%' order by seq")
        .pluck()
        .all();
    const pass = (freeBytes: number, ms = 600_000) => {
      free = freeBytes;
      return passOf(t, ms);
    };
    await pass(5_000 * MIB, 60_000);
    await pass(900 * MIB);
    // Just over the limit is not yet the end of it.
    await pass(2_100 * MIB);
    expect(told()).toEqual(['storage.disk_low']);
    await pass(3_000 * MIB);
    await pass(3_000 * MIB);
    expect(told()).toEqual(['storage.disk_low', 'storage.disk_recovered']);
    await pass(900 * MIB);
    expect(told()).toHaveLength(3);
    t.close();
  });

  it('L02 AC 15: at 50 MiB commands fail db.readonly; storage.deleteBackup still runs', async () => {
    const data = tempDir();
    const a = boot(data.path);
    const { value } = await a.client.storage.backup({});
    kernel.clock.advance(0);
    for await (const frame of await a.client.jobs.watch({ jobId: value.jobId })) void frame;
    const { items } = await a.client.storage.listBackups({});
    const manual = items.find((b) => b.kind === 'manual');
    free = 50 * MIB;
    kernel.clock.advance(60_000);
    expect((await failure(a.client.storage.backup({})))?.code).toBe('db.readonly');
    expect((await failure(a.client.storage.checkIntegrity({})))?.code).toBe('db.readonly');
    await expect(a.client.storage.stats({})).resolves.toMatchObject({ diskState: 'critical' });
    const grant = { host: 'secure.gravatar.com' };
    await expect(a.client.media.removeHost(grant)).resolves.toMatchObject({ value: { ok: true } });
    expect((await failure(a.client.media.addHost(grant)))?.code).toBe('db.readonly');
    expect((await a.client.media.listHosts({})).items.map((row) => row.host)).not.toContain(
      grant.host,
    );
    if (!manual) throw new Error('no manual backup');
    await expect(a.client.storage.deleteBackup({ id: manual.id })).resolves.toMatchObject({
      value: { ok: true },
    });
    a.t.close();
    data.cleanup();
  });

  it('storage.stats reports freeDiskBytes null when the volume cannot be measured', async () => {
    const data = tempDir();
    const a = boot(data.path);
    await expect(a.client.storage.stats({})).resolves.toMatchObject({ freeDiskBytes: null });
    free = 900 * MIB;
    kernel.clock.advance(60_000);
    await expect(a.client.storage.stats({})).resolves.toMatchObject({ freeDiskBytes: 900 * MIB });
    a.t.close();
    data.cleanup();
  });

  it('L02 AC 15: at 400 MiB backups fail storage.disk_full', async () => {
    const data = tempDir();
    free = 400 * MIB;
    const a = boot(data.path);
    expect((await failure(a.client.storage.backup({})))?.code).toBe('storage.disk_full');
    a.t.close();
    data.cleanup();
  });

  it('L02 AC 15: the procedures declaring allowedAtCriticalDisk are exactly the §5.12 list', () => {
    const doc = readFileSync(join(process.cwd(), 'docs/spec/logic/L02-storage.md'), 'utf8');
    const section = doc.slice(
      doc.indexOf('The members declared at M1'),
      doc.indexOf('Later milestones add theirs'),
    );
    const listed = [...section.matchAll(/`([a-z][A-Za-z0-9]*(?:\.[A-Za-z0-9]+)+)`/g)]
      .map((m) => m[1])
      .sort();
    const declared = Object.entries(procedureMetas)
      .filter(([, m]) => (m as { allowedAtCriticalDisk?: boolean }).allowedAtCriticalDisk)
      .map(([path]) => path)
      .sort();
    expect(declared).toEqual(listed);
  });
});

describe('integrity (L02 §5.9)', () => {
  it('L02 AC 17: after an unclean shutdown quick_check runs; a corrupted file emits storage.integrity_failed', async () => {
    const data = tempDir();
    const a = boot(data.path);
    a.t.close();
    const file = join(data.path, 'koda.db');
    const conn = new Database(file);
    conn.exec(`create table fixture (a text); create index fixture_a on fixture (a);`);
    const insert = conn.prepare('insert into fixture values (?)');
    for (let i = 0; i < 200; i++) insert.run(`row-${i}`);
    conn
      .prepare("update kernel_meta set value = '\"running\"' where key = 'boot.lastShutdown'")
      .run();
    const root = conn
      .prepare("select rootpage from sqlite_schema where name = 'fixture_a'")
      .pluck()
      .get() as number;
    const pageSize = conn.pragma('page_size', { simple: true }) as number;
    conn.pragma('wal_checkpoint(TRUNCATE)');
    conn.pragma('journal_mode = DELETE');
    conn.close();
    const fd = openSync(file, 'r+');
    writeSync(fd, Buffer.alloc(64, 0xff), 0, 64, (root - 1) * pageSize + 8);
    closeSync(fd);

    const b = boot(data.path);
    kernel.clock.advance(0);
    const events = () => {
      const read = new Database(file, { readonly: true });
      try {
        return read
          .prepare("select payload from events where name = 'storage.integrity_failed'")
          .pluck()
          .all();
      } finally {
        read.close();
      }
    };
    await vi.waitFor(() => expect(events()).toHaveLength(1));
    expect(JSON.parse(events()[0] as string)).toMatchObject({ check: 'quick_check' });
    b.t.close();
    data.cleanup();
  });
});

describe('the weekly check (L02 §5.9, R5653)', () => {
  function weekly() {
    const { t, client } = boot(join(tmp.path, 'data'));
    const { conn } = t.core.db;
    const due = conn
      .prepare("select run_at from jobs where kind = 'storage.weeklyCheck' and status = 'queued'")
      .pluck();
    return {
      t,
      client,
      conn,
      due,
      told: () =>
        conn
          .prepare("select payload from events where name = 'storage.integrity_failed'")
          .pluck()
          .all(),
      async pass() {
        const started = kernel.clock.now();
        conn.prepare("update jobs set run_at = 0 where kind = 'storage.weeklyCheck'").run();
        kernel.clock.advance(WHOLE_FILE_AFTER_START_MS);
        await expect.poll(() => due.get(), { timeout: 20_000 }).toBeGreaterThan(started + 6 * DAY);
      },
    };
  }
  const DAY = 86_400_000;

  it('comes a day after the first start, and then each week', async () => {
    const w = weekly();
    expect(w.due.get()).toBe(kernel.clock.now() + DAY);
    await w.pass();
    expect(w.due.get()).toBe(kernel.clock.now() + 7 * DAY);
    expect(w.told()).toEqual([]);
    w.t.close();
  });

  it('makes a text index again that is broken or has not every row, and tells nobody', async () => {
    const w = weekly();
    const { conn } = w;
    conn.exec(`insert into skills_fts(skill_id, title, description, name)
      values ('skl_1', 'Lighthouse', 'About a harbour', 'light')`);
    await w.client.tasks.create({ title: 'Harbour' });
    await w.client.search.query({ q: 'harbour' });
    const found = (index: string) =>
      conn.prepare(`select count(*) from ${index} where ${index} match 'harbour'`).pluck().get();
    conn.unsafeMode(true);
    conn.exec(`update skills_fts_data set block = zeroblob(8) where id > 100;
      insert into search_fts(search_fts) values ('delete-all')`);
    conn.unsafeMode(false);
    expect(conn.pragma('integrity_check', { simple: true })).toMatch(/fts5/);
    expect(found('search_fts')).toBe(0);
    await w.pass();
    expect(conn.pragma('integrity_check', { simple: true })).toBe('ok');
    expect(found('skills_fts')).toBe(1);
    expect(w.told()).toEqual([]);
    w.t.close();
  });

  it('R5656: a call that meets a damaged page says so, and the file is checked at once', async () => {
    const w = weekly();
    const find = () => w.client.search.query({ q: 'harbour' });
    await w.client.tasks.create({ title: 'Harbour' });
    expect((await find()).groups).not.toEqual([]);
    w.conn.unsafeMode(true);
    w.conn.exec('update search_fts_data set block = zeroblob(8) where id > 100');
    w.conn.unsafeMode(false);
    expect((await failure(find()))?.code).toBe('db.corrupt');
    kernel.clock.advance(0);
    await expect.poll(async () => (await failure(find()))?.code).toBeUndefined();
    expect((await find()).groups).not.toEqual([]);
    expect(w.told()).toEqual([]);
    w.t.close();
  });

  it('marks a file whose bytes are not the ones of its name', async () => {
    const w = weekly();
    const layout = storageLayout(join(tmp.path, 'data'));
    const put = (text: string, written = text) => {
      const hex = createHash('sha256').update(text).digest('hex');
      mkdirSync(dirname(blobPath(layout, hex)), { recursive: true });
      writeFileSync(blobPath(layout, hex), written);
      w.conn
        .prepare(
          `insert into blobs (id, size_bytes, mime, status, created_at)
           values (?, ?, 'text/plain', 'ok', ?)`,
        )
        .run(`blb_${hex}`, text.length, kernel.clock.now());
      return () =>
        w.conn.prepare('select status from blobs where id = ?').pluck().get(`blb_${hex}`);
    };
    const [good, bad] = [put('good'), put('bad', 'else')];
    await w.pass();
    expect([good(), bad()]).toEqual(['ok', 'corrupt']);
    w.t.close();
  });

  it('tells a file that is broken, and looks again after a week', async () => {
    const w = weekly();
    w.conn.pragma('foreign_keys = off');
    w.conn
      .prepare(
        "insert into blob_refs (blob_id, owner_kind, owner_id, created_at) values (?, 'upload', 'u', 1)",
      )
      .run(`blb_${'0'.repeat(64)}`);
    w.conn.pragma('foreign_keys = on');
    await w.pass();
    expect(w.told().map((row) => JSON.parse(String(row)) as unknown)).toEqual([
      { check: 'foreign_key_check', detailKey: 'storage.integrity_failed' },
    ]);
    w.t.close();
  });
});

describe('schema (L02 §2.3, §5.5)', () => {
  const schema = () => {
    const t = migratedTestDb();
    const rows = t.db.conn
      .prepare("select type, name, sql from sqlite_schema where name not like 'sqlite_%'")
      .all() as { type: string; name: string; sql: string | null }[];
    const info = (table: string) =>
      t.db.conn.prepare(`pragma table_info("${table}")`).all() as {
        name: string;
        type: string;
        pk: number;
      }[];
    return { t, rows, info };
  };

  it('L02 AC 19: every table is in the §2.3 index and no retired name is used', () => {
    const doc = readFileSync(join(process.cwd(), 'docs/spec/logic/L02-storage.md'), 'utf8');
    const index = doc.slice(doc.indexOf('### 2.3 Table index'), doc.indexOf('### 2.4 Projections'));
    const indexed = new Set(
      index
        .split('\n')
        .filter((l) => l.startsWith('| ') && !l.startsWith('| Table') && !l.startsWith('| ---'))
        .flatMap((l) => (l.split('|')[1] ?? '').split(',').map((n) => n.trim())),
    );
    const { t, rows } = schema();
    const fts = rows
      .filter((r) => r.type === 'table' && /using fts5/i.test(r.sql ?? ''))
      .map((r) => r.name);
    const shadow = (name: string) => fts.some((f) => name.startsWith(`${f}_`));
    const tables = rows.filter((r) => r.type === 'table' && !shadow(r.name)).map((r) => r.name);
    expect(tables.filter((n) => !indexed.has(n))).toEqual([]);
    const retired = [
      'locks',
      'budget_limits',
      'runtime_threads',
      'conversation_reads',
      'knowledge_jobs',
    ];
    expect(tables.filter((n) => retired.includes(n))).toEqual([]);
    t.close();
  });

  it('L02 AC 26: every FTS5 content_rowid is an INTEGER PRIMARY KEY of its source table', () => {
    const { t, rows, info } = schema();
    const fts = rows.filter((r) => r.type === 'table' && /using fts5/i.test(r.sql ?? ''));
    expect(fts.length).toBeGreaterThan(0);
    for (const table of fts) {
      const content = /content\s*=\s*'([^']+)'/i.exec(table.sql ?? '')?.[1];
      if (!content) continue;
      const rowid = /content_rowid\s*=\s*'([^']+)'/i.exec(table.sql ?? '')?.[1] ?? 'rowid';
      const pk = info(content).filter((c) => c.pk > 0);
      expect(pk, `${table.name} → ${content}.${rowid}`).toEqual([
        expect.objectContaining({ name: rowid, type: 'INTEGER' }),
      ]);
    }
    t.close();
  });
});

describe('retention (L02 §5.7)', () => {
  it('L02 AC 10: idempotency rows after 24 h, events after 90 days, audit after 365 days', () => {
    const t = migratedTestDb();
    const events = createEventStore({ db: t.db, clock: t.clock, ids: t.ids });
    const add = (audit: boolean) =>
      t.db.write((tx) => events.append(tx, { name: 'x.y', principal: 'system', audit }));
    const idem = t.db.conn.prepare(
      "insert into idempotency_keys values (?, 'local-desktop', 'p', 'h', '{}', ?)",
    );
    idem.run('old', t.clock.now());
    add(false);
    add(true);
    t.clock.advance(RETENTION.idempotencyMs + 1);
    idem.run('new', t.clock.now());
    expect(pruneKernelTables(t.db, t.clock.now())).toEqual({ idempotency: 1, events: 0 });
    t.clock.advance(RETENTION.eventsMs);
    expect(pruneKernelTables(t.db, t.clock.now()).events).toBe(1);
    t.clock.advance(RETENTION.auditMs);
    expect(pruneKernelTables(t.db, t.clock.now()).events).toBe(1);
    expect(t.db.conn.prepare('select count(*) from events').pluck().get()).toBe(0);
    t.close();
  });

  it('R4577: forgets a command on a host after 90 days and any other audit event after 365', () => {
    const t = migratedTestDb();
    const events = createEventStore({ db: t.db, clock: t.clock, ids: t.ids });
    for (const name of ['host.exec', 'host.archived'])
      t.db.write((tx) => events.append(tx, { name, principal: 'system', audit: true }));
    const left = () => t.db.conn.prepare('select name from events order by seq').pluck().all();
    t.clock.advance(RETENTION.hostExecMs);
    pruneKernelTables(t.db, t.clock.now());
    expect(left()).toEqual(['host.exec', 'host.archived']);
    t.clock.advance(1);
    pruneKernelTables(t.db, t.clock.now());
    expect(left()).toEqual(['host.archived']);
    t.close();
  });

  it('L18 §2.4: keeps every event the slowest durable consumer has not read', () => {
    const t = migratedTestDb();
    const events = createEventStore({ db: t.db, clock: t.clock, ids: t.ids });
    const cursors = createEventCursors(t);
    const add = () =>
      t.db.write((tx) => events.append(tx, { name: 'x.y', principal: 'system' }).seq);
    const read = add();
    const unread = add();
    t.db.write((tx) => {
      cursors.set(tx, 'fast', unread);
      cursors.set(tx, 'slow', read);
    });
    t.clock.advance(RETENTION.eventsMs + 1);
    expect(pruneKernelTables(t.db, t.clock.now()).events).toBe(1);
    expect(t.db.conn.prepare('select seq from events').pluck().all()).toEqual([unread]);
    t.db.write((tx) => cursors.set(tx, 'slow', unread));
    expect(pruneKernelTables(t.db, t.clock.now()).events).toBe(1);
    t.close();
  });
});

describe('backups (L02 §5.8)', () => {
  it('L02 AC 40: deleteBackup removes the file and the row after the confirm and writes storage.backup_deleted', async () => {
    const data = tempDir();
    const a = boot(data.path);
    const { value } = await a.client.storage.backup({});
    kernel.clock.advance(0);
    const frames: string[] = [];
    for await (const frame of await a.client.jobs.watch({ jobId: value.jobId })) {
      frames.push(frame.type === 'snapshot' ? frame.value.status : frame.type);
    }
    expect(frames.at(-2)).toBe('done');
    expect(frames.at(-1)).toBe('end');
    const { items } = await a.client.storage.listBackups({});
    const manual = items.find((b) => b.kind === 'manual');
    if (!manual) throw new Error('no manual backup');
    const files = () => {
      const dir = join(data.path, 'backups', 'manual');
      return existsSync(dir) ? statSync(dir).isDirectory() : false;
    };
    expect(files()).toBe(true);
    await a.client.storage.deleteBackup({ id: manual.id });
    expect(a.bridge.calls.map((c) => c.method)).toContain('os.confirm');
    const after = await a.client.storage.listBackups({});
    expect(after.items.find((b) => b.id === manual.id)).toBeUndefined();
    a.t.close();
    const conn = new Database(join(data.path, 'koda.db'), { readonly: true });
    const n = conn
      .prepare("select count(*) from events where name = 'storage.backup_deleted'")
      .pluck()
      .get();
    conn.close();
    expect(n).toBe(1);
    data.cleanup();
  });
});
