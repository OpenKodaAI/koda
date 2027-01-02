import ExcelJS from 'exceljs';
import { tempDir } from '../kernel/testing';
import { Readable } from 'node:stream';
import { fakeHostBridge } from '../api/testing';
import { ArtifactSchema } from '@koda/contracts/entities/artifacts';
import type { LinkArtifact } from '@koda/contracts/link/shared';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import {
  mkdir,
  open,
  realpath,
  stat,
  readFile,
  readdir,
  link,
  symlink,
  rename,
  writeFile,
  unlink,
} from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEventStore, createKernelMeta } from '../db';
import { migratedTestDb, MIGRATIONS, seedSession } from '../db/testing';
import { createDomainBus, KodaError, realClock, seededRandom } from '../kernel';
import { createStorage, createKeyedMutex, writeZip } from '../storage';
import { createSearch, type SearchSource } from '../search';
import { isWithin } from '../workspace';
import type { ArtifactDeps, ArtifactFiles, ArtifactRootProof } from './ports';
import { createArtifacts } from './create';
import { createArtifactFrames } from './frames';
import { FRAME_BOOTSTRAP } from '@koda/contracts/security/frame-csp';

const local = { principal: 'local-desktop', clientId: 'desktop' } as const;
const device = { principal: 'device:reader', clientId: 'reader' } as const;

function checked(path: string, root: string) {
  if (path !== root && !isWithin(path, root)) throw new KodaError('artifact.path_forbidden');
}

async function fixture(override: Partial<ArtifactDeps> = {}) {
  const t = migratedTestDb();
  const { agentId, conversationId, sessionId } = seedSession(t.db, t.ids);
  const outside = tempDir();
  const root = join(outside.path, 'output');
  await mkdir(root);
  const location = { current: root };
  const meta = createKernelMeta(t);
  const events = createEventStore(t);
  const domainBus = createDomainBus();
  t.db.write((tx) => meta.set(tx, 'instance.id', t.ids.ulid()));
  const storage = createStorage({
    ...t,
    events,
    meta,
    domainBus,
    dataDir: t.dir,
    osTmpDir: t.dir,
    appVersion: 'test',
    migrations: MIGRATIONS,
    random: seededRandom(23),
    randomToken: () => t.ids.ulid(),
    freeDiskBytes: () => 10_000_000_000,
    bridge: fakeHostBridge({
      'os.confirm': () => ({ confirmed: true }),
      'loginItem.remove': () => ({ ok: true, method: 'test' }),
      'power.cancelAllWakes': () => ({ ok: true, removed: 0 }),
    }),
    settings: { backupAuto: () => false, backupKeep: () => 1, workspaceFolder: async () => t.dir },
    restart: { request() {} },
    agentFolders: () => ({ outputDir: location.current, extraDirs: [], restrictToOutputDir: true }),
    pathsHeldOpen: () => [],
  });
  storage.boot({ uncleanShutdown: false, safeMode: true });
  const files: ArtifactFiles = {
    async openFile(root, path) {
      const real = await realpath(path);
      checked(real, root);
      const fh = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      return { fh, real, stat: await fh.stat(), ref: real };
    },
    async withDirectory(root, path, _access, run) {
      const real = await realpath(path);
      checked(real, root);
      return run({ real, ref: real, stat: await stat(real) }, async () => {
        if ((await realpath(path)) !== real) throw new KodaError('artifact.path_forbidden');
      });
    },
    review: () => 'allow',
  };
  const sign = (proof: ArtifactRootProof) =>
    createHash('sha256').update(JSON.stringify(proof)).digest('hex');
  const markFile = vi.fn();
  const deps: ArtifactDeps = {
    ...t,
    domainBus,
    events,
    dataDir: t.dir,
    blobs: storage.blobs,
    accounting: storage.accounting,
    agents: {
      ids: () => [agentId],
      output: () => location.current,
      name: () => 'Ada',
      assertAccess() {},
    },
    authority: { issue: sign, accepts: (proof, tag) => sign(proof) === tag },
    files,
    bridge: null,
    download: async () => {
      throw new Error();
    },
    mutex: createKeyedMutex(),
    taint: { tainted: () => false, markFile },
    media: {
      officeType: () => undefined,
      officeMime: () => undefined,
      probe: async (header, name) => {
        const mime = name.endsWith('.pdf')
          ? 'application/pdf'
          : name.endsWith('.svg')
            ? 'image/svg+xml'
            : name.endsWith('.html')
              ? 'text/html'
              : name.endsWith('.png')
                ? 'image/png'
                : 'text/plain';
        return {
          mime,
          flags: { executable: Buffer.from(header).subarray(0, 2).toString() === '#!' },
        };
      },
    },
    readBlob: async (id, limit) => {
      const info = storage.blobs.resolve(id);
      if (!info || info.size > limit || (await storage.blobs.verify(id)) !== 'ok')
        throw new KodaError('blob.not_found');
      return readFile(info.path);
    },
    imageUrl: (id) => 'koda-blob://' + id + '?derivative=display-image',
    watch: () => () => {},
    ...override,
  };
  const artifacts = createArtifacts(deps);
  function openSearch(...sources: SearchSource[]) {
    const search = createSearch({
      ...t,
      meta,
      onFeedAppended: (fn) => t.bus.on('feed.appended', fn),
    });
    for (const source of sources) search.register(source);
    search.start();
    return search;
  }
  const search = openSearch(artifacts.search);
  const { service } = artifacts;
  const get = (id: string) => service.get({ id: id as `art_${string}` }, local);
  const list = () => service.list({ agentId, limit: 100 }, local);
  const create = (path: string, content: string | Uint8Array) =>
    artifacts.create({ agentId, path, content, conversationId });
  return {
    ...t,
    outside,
    root,
    location,
    agentId,
    conversationId,
    sessionId,
    storage,
    artifacts,
    openSearch,
    search,
    deps,
    service,
    get,
    list,
    create,
    async finish() {
      await artifacts.stop();
      search.stop();
      storage.stop();
      t.close();
      outside.cleanup();
    },
  };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

let t: Fixture;
beforeEach(async () => {
  t = await fixture();
});
afterEach(async () => {
  await t.finish();
});

it('L14 AC 10: create_artifact prefers a task, corrects type and stores every explicit call', async () => {
  const task = { id: 'task-id', label: 'KODA-8' };
  const first = await t.artifacts.create({
    agentId: t.agentId,
    path: 'notes.md',
    title: 'Notes',
    type: 'chart',
    content: 'Plan A',
    conversationId: t.conversationId,
    task,
    summary: 'Launch',
  });
  const second = await t.create('notes.md', 'Plan B');
  expect(await t.get(second.id)).toMatchObject({
    id: first.id,
    type: 'markdown',
    currentVersion: 2,
    origin: { kind: 'task', ...task },
    versions: [
      { version: 2, author: 'agent' },
      { version: 1, author: 'agent' },
    ],
  });
  const other = await t.create('report.md', 'Quarterly');
  expect(other.origin).toMatchObject({ kind: 'conversation', id: t.conversationId });
  expect(await readFile(other.path, 'utf8')).toBe('Quarterly');
});

it('L14 AC 19: prunes 10000 ignored leaves before stat and limits discovery to two directories', async () => {
  const ignored = join(t.root, 'node_modules');
  await mkdir(ignored);
  await Promise.all(
    Array.from({ length: 100 }, (_, i) => async () => {
      for (let n = 0; n < 100; n++) await writeFile(join(ignored, `${i}-${n}.js`), 'ignored');
    }).map((run) => run()),
  );
  await writeFile(join(t.root, '.gitignore'), 'ignored/\n');
  for (const name of ['dist', 'ignored', 'deep/one/two', 'docs']) {
    const dir = join(t.root, name);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'skip.md'), 'ignored');
  }
  await writeFile(join(t.root, 'docs', '.kodaignore'), 'skip.md\n');
  await writeFile(join(t.root, '~$cache.md'), 'temp');
  const opened = vi.spyOn(t.deps.files, 'openFile');
  expect(await t.artifacts.scan(t.agentId)).toMatchObject({ added: 0 });
  expect(opened.mock.calls.some(([, path]) => path.startsWith(ignored))).toBe(false);
  const explicit = await t.create('a/b/c/d/plan.md', 'Quarterly plan');
  expect(explicit).toMatchObject({ type: 'markdown' });
  const tracked = await t.service.track(
    { agentId: t.agentId, path: join(t.root, 'deep/one/two/skip.md') },
    local,
  );
  expect(tracked.value).toMatchObject({ type: 'markdown' });
  await t.artifacts.scan(t.agentId);
  expect((await t.list()).items).toHaveLength(2);
}, 60_000);

it('L14 §5.6 accepts the configured spelling of a canonical output directory only', async () => {
  const alias = join(t.dir, 'selected');
  const other = join(t.dir, 'other');
  await symlink(t.root, alias, 'junction');
  await symlink(t.root, other, 'junction');
  t.deps.agents.configuredOutput = () => alias;
  await writeFile(join(t.root, 'note.md'), 'A note');
  const track = (path: string) => t.service.track({ agentId: t.agentId, path }, local);
  const { value } = await track(join(alias, 'note.md'));
  expect(value.path).toBe(join(t.root, 'note.md'));
  expect((await track(join(t.root, 'note.md'))).value.id).toBe(value.id);
  await expect(track(join(other, 'note.md'))).rejects.toMatchObject({
    code: 'artifact.path_forbidden',
  });
  await expect(track(alias + '/../other/note.md')).rejects.toMatchObject({
    code: 'artifact.path_forbidden',
  });
});
it('refuses symlink, hardlink, hidden and quarantined sources and symlinked intermediate destinations', async () => {
  const privateFile = join(t.dir, 'private.md');
  await writeFile(privateFile, 'outside');
  await link(privateFile, join(t.root, 'linked.md'));
  await symlink(t.dir, join(t.root, 'alias'), 'junction');
  await writeFile(join(t.root, '.draft.md'), 'hidden');
  await writeFile(join(t.root, 'AGENTS.md'), 'unapproved');
  t.deps.files.review = (path) => (path.endsWith('AGENTS.md') ? 'deny' : 'allow');
  expect(await t.artifacts.scan(t.agentId)).toMatchObject({ added: 0 });
  for (const path of ['linked.md', 'alias/private.md', '../private.md', '.draft.md', 'AGENTS.md']) {
    await expect(t.service.track({ agentId: t.agentId, path }, local)).rejects.toMatchObject({
      code: 'artifact.path_forbidden',
    });
  }
  await expect(t.create('alias/output.md', 'bad')).rejects.toMatchObject({
    code: 'artifact.path_forbidden',
  });
  await expect(stat(join(t.dir, 'output.md'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('L14 AC 12: preserves a moved file, marks an absence and reattaches from its content', async () => {
  const artifact = await t.create('plan.md', 'same bytes');
  const other = join(t.root, 'sub', 'new.md');
  await mkdir(join(t.root, 'sub'));
  await rename(artifact.path, other);
  await t.artifacts.scan(t.agentId);
  expect(await t.get(artifact.id)).toMatchObject({
    path: other,
    currentVersion: 1,
    state: 'present',
  });
  await rename(other, join(t.dir, 'away'));
  expect(await t.artifacts.scan(t.agentId)).toMatchObject({ missing: 1 });
  expect(await t.get(artifact.id)).toMatchObject({ state: 'missing' });
  t.clock.advance(10 * 60_000);
  await writeFile(artifact.path, 'same bytes');
  await t.artifacts.scan(t.agentId);
  expect(await t.get(artifact.id)).toMatchObject({ state: 'present', currentVersion: 1 });
});

it('L14 §5.7: a native move over identical tracked bytes adds a distinct version', async () => {
  const source = await t.create('source.md', 'same bytes');
  const target = await t.create('target.md', 'same bytes');
  await rename(source.path, target.path);
  await t.artifacts.scan(t.agentId, {
    runId: t.ids.next('run'),
    conversationId: t.conversationId,
    movedTo: target.path,
  });
  expect((await t.get(source.id)).state).toBe('missing');
  const item = await t.get(target.id);
  expect(item.versions).toMatchObject([
    { version: 2, author: 'agent' },
    { version: 1, author: 'agent' },
  ]);
  expect(item.versions[0]?.blobId).toBe(item.versions[1]?.blobId);
});

it('L14 AC 33: ignores a reused identity outside the move window', async () => {
  const first = await t.create('one.md', 'initial text');
  await unlink(first.path);
  await t.artifacts.scan(t.agentId);
  t.clock.advance(600_000);
  const path = join(t.root, 'two.md');
  await writeFile(path, 'different');
  const file = await stat(path);
  t.db.write(({ conn }) =>
    conn
      .prepare('update artifacts set file_key=? where id=?')
      .run(`${file.dev}:${file.ino}`, first.id),
  );
  expect(await t.artifacts.scan(t.agentId)).toMatchObject({ added: 1 });
  expect(await t.get(first.id)).toMatchObject({
    state: 'missing',
    currentVersion: 1,
    origin: first.origin,
  });
  expect((await t.list()).items[0]?.id).not.toBe(first.id);
});

it('L14 AC 28: confines an external run and its copies to one conversation', async () => {
  const owner = await t.create('owner.md', 'owner');
  const run = {
    agentId: t.agentId,
    runId: t.ids.next('run'),
    conversationId: t.conversationId,
    external: true,
  };
  const external = await t.artifacts.create({ ...run, path: 'reply.md', content: 'hello' });
  expect(external).toMatchObject({
    path: join(t.root, 'external', t.conversationId, 'reply.md'),
    origin: { kind: 'conversation', id: t.conversationId },
  });
  await expect(
    t.artifacts.create({ ...run, path: 'other.md', fromPath: owner.path }),
  ).rejects.toMatchObject({ code: 'artifact.path_forbidden' });
  await writeFile(join(t.root, 'external', t.conversationId, 'placed.md'), 'hello again');
  await t.artifacts.scan(t.agentId);
  expect((await t.list()).items.find((item) => item.title === 'placed.md')?.origin).toBeUndefined();
  expect(t.artifacts.forRun(t.agentId, run).map((item) => item.id)).toEqual([external.id]);
});

it('L14 AC 34: a CLI scan attributes only the changed files observed in its own turn', async () => {
  const runId = t.ids.next('run');
  const mark = vi.fn();
  t.deps.taint = { tainted: () => true, markFile: mark };
  const notes = join(t.root, 'notes.md'),
    old = join(t.root, 'previous.md');
  await writeFile(old, 'existing');
  await writeFile(notes, 'new');
  await t.artifacts.scan(t.agentId, {
    runId,
    conversationId: t.conversationId,
    changedPaths: new Set([notes]),
  });
  expect(mark).toHaveBeenCalledTimes(1);
  expect(mark).toHaveBeenCalledWith(notes, expect.any(String), runId);
  const lookup = t.db.conn.prepare('select origin_id, run_id from artifacts where path=?');
  expect(lookup.get(notes)).toMatchObject({ origin_id: t.conversationId, run_id: runId });
  expect(lookup.get(old)).toMatchObject({ origin_id: null, run_id: null });
});

it('L14 AC 34: a replacement between discovery and opening cannot inherit the observed run', async () => {
  const notes = join(t.root, 'changed-later.md');
  await writeFile(notes, 'old');
  const original = t.deps.files.openFile;
  let changed = false;
  vi.spyOn(t.deps.files, 'openFile').mockImplementation(async (root, path, access) => {
    if (path === notes && !changed) {
      changed = true;
      await writeFile(notes, 'later version');
    }
    return original(root, path, access);
  });
  const mark = vi.fn();
  t.deps.taint = { tainted: () => true, markFile: mark };
  await t.artifacts.scan(t.agentId, {
    runId: t.ids.next('run'),
    conversationId: t.conversationId,
    changedPaths: new Set([notes]),
    current: (_, stat) => stat.size === 3,
  });
  expect(changed).toBe(true);
  expect(mark).not.toHaveBeenCalled();
  expect(
    t.db.conn.prepare('select origin_id,run_id from artifacts where path=?').get(notes),
  ).toMatchObject({ origin_id: null, run_id: null });
});

it('L14 AC 34: only a tainted CLI run marks the digest and run id in the registration pass', async () => {
  const runId = t.ids.next('run');
  const mark = vi.fn();
  t.deps.taint = { tainted: (id) => id === runId, markFile: mark };
  const path = join(t.root, 'notes.md');
  await writeFile(path, 'CLI notes');
  await t.artifacts.scan(t.agentId, { runId, conversationId: t.conversationId });
  expect(mark).toHaveBeenCalledWith(
    path,
    createHash('sha256').update('CLI notes').digest('hex'),
    runId,
  );
  expect(t.db.conn.prepare('select run_id from artifacts where path=?').pluck().get(path)).toBe(
    runId,
  );
  await writeFile(join(t.root, 'clean.md'), 'clean');
  await t.artifacts.scan(t.agentId, { runId: t.ids.next('run') });
  expect(mark).toHaveBeenCalledTimes(1);
});

it('L14 AC 17: refuses before writing when the workspace or agent is full', async () => {
  vi.spyOn(t.deps.accounting, 'reserveWorkspace').mockImplementationOnce(() => {
    throw new KodaError('storage.workspace_full');
  });
  await expect(t.create('notes.md', 'changes')).rejects.toMatchObject({
    code: 'storage.workspace_full',
  });
  vi.spyOn(t.deps.accounting, 'reserve').mockImplementationOnce(() => {
    throw new KodaError('storage.quota_exceeded');
  });
  await expect(t.create('notes.md', 'changes')).rejects.toMatchObject({
    code: 'storage.quota_exceeded',
  });
  await expect(stat(join(t.root, 'notes.md'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('L14 AC 21: a 60 MB file keeps its metadata and cannot be restored by version', async () => {
  const path = join(t.root, 'notes.txt');
  await writeFile(path, Buffer.alloc(60_000_000, 65));
  const value = ArtifactSchema.parse(
    (await t.service.track({ agentId: t.agentId, path }, local)).value,
  );
  expect(await t.get(value.id)).toMatchObject({
    versions: [{ blobId: null, sizeBytes: 60_000_000 }],
  });
  await expect(t.service.restoreVersion({ id: value.id, version: 1 }, local)).rejects.toMatchObject(
    { code: 'artifact.no_version_copy' },
  );
});

function seedListing(numberOfFiles: number) {
  t.db.write(({ conn }) => {
    const insert =
      conn.prepare(`insert into artifacts(id,agent_id,title,path,type,kind,source,extension,size_bytes,content_hash,mtime_ms,state_changed_at,created_at,updated_at)
 values(?,?,?,?,'markdown','document','plain','md',0,?,0,0,0,?)`);
    for (let i = 0; i < numberOfFiles; i++)
      insert.run(
        t.ids.next('art'),
        t.agentId,
        'x.md',
        join(t.root, i + 'x.md'),
        'a'.repeat(64),
        t.clock.now(),
      );
  });
}

it('L14 §8: measures cold and cached thumbnails and real watcher to list latency', async ({
  annotate,
}) => {
  const content = '# Status report\n'.repeat(4096);
  const report = await t.create('report.md', content);
  const input = { id: report.id, purpose: 'thumbnail' } as const;
  const thumbnail: number[] = [];
  for (let i = 0; i < 11; i++) {
    const start = performance.now();
    const result = await t.service.content(input, local);
    thumbnail.push(performance.now() - start);
    expect(result?.type).toBe('markdown');
  }
  delete t.deps.watch;
  t.deps.clock = realClock;
  await t.artifacts.start();
  const start = performance.now();
  await writeFile(report.path, content + 'edited');
  await vi.waitFor(
    async () => {
      const items = (await t.list()).items;
      expect(items[0]?.currentVersion).toBe(2);
    },
    // It bounds a hang. The time itself is reported and fails nothing (L27 §5.4).
    { timeout: 20_000, interval: 10 },
  );
  const watchedMs = performance.now() - start;
  await annotate(JSON.stringify({ coldMs: thumbnail[0], cachedMs: thumbnail.slice(1), watchedMs }));
}, 60_000);

it('L14 §8: pages 2000 artifacts in order and measures the per-page latency budget', async ({
  annotate,
}) => {
  await t.artifacts.start();
  seedListing(2000);
  const ids = new Set<string>();
  const samples: number[] = [];
  let cursor: string | null = null;
  do {
    const input = { agentId: t.agentId, limit: 100, ...(cursor ? { cursor } : {}) };
    const start = performance.now();
    const page = await t.service.list(input, local);
    samples.push(performance.now() - start);
    cursor = page.nextCursor;
    for (const file of page.items) ids.add(file.id);
  } while (cursor && samples.length < 21);
  expect(ids.size).toBe(2000);
  expect(samples).toHaveLength(20);
  await annotate(JSON.stringify({ listMs: samples }));
});

it('charges native writes once across a first measurement, registration, replace and recount', async () => {
  const path = join(t.root, 'file.md');
  const { accounting } = t.storage;
  await accounting.ensureMeasured(t.agentId);
  const before = accounting.summary(t.agentId).usedBytes;
  if (before === null) throw new Error();
  let previous = 0;
  let copies = 0;
  for (const body of ['one', 'replacement']) {
    const size = Buffer.byteLength(body);
    const reservation = accounting.reserve(t.agentId, size - previous);
    try {
      await writeFile(path, body);
      t.db.write((tx) => accounting.applyDelta(tx, t.agentId, { artifacts: size - previous }));
    } finally {
      reservation.release();
    }
    await t.artifacts.register({ agentId: t.agentId, path, author: 'agent' });
    copies += size;
    expect(accounting.summary(t.agentId).usedBytes).toBe(before + copies + size);
    const measured = await accounting.storage({ id: t.agentId, recount: true }, local);
    expect(measured.usedBytes).toBe(before + copies + size);
    previous = size;
  }
});

it('L14 AC 20: untracks the oldest row at 5001 without deleting the corresponding file', async () => {
  const first = await t.create('old.md', 'old');
  const version = (await t.get(first.id)).versions[0];
  t.clock.advance(200);
  seedListing(4999);
  await t.create('new.md', 'new');
  expect(t.db.conn.prepare('select count(*) from artifacts').pluck().get()).toBe(5000);
  expect(t.db.conn.prepare('select 1 from artifacts where id=?').get(first.id)).toBeUndefined();
  expect(t.storage.blobs.info(version?.blobId ?? '')?.refs).toBe(0);
  expect(await stat(first.path)).toMatchObject({ size: 3 });
  expect(
    t.db.conn
      .prepare(
        "select json_extract(payload,'$.reason') from events where name='artifact.deleted' and entity_id=?",
      )
      .pluck()
      .get(first.id),
  ).toBe('untracked');
});

it('L14 AC 20: rescans retain a full catalog until the untracked file actually changes', async () => {
  const first = await t.create('first.md', 'original');
  t.clock.advance(100);
  seedListing(4999);
  t.db.write(({ conn }) =>
    conn
      .prepare('update artifacts set registered_root=? where id!=?')
      .run(join(t.outside.path, 'former'), first.id),
  );
  await t.create('current.md', 'new');
  expect(await t.artifacts.scan(t.agentId)).toEqual({ added: 0, changed: 0, missing: 0 });
  expect(t.db.conn.prepare('select 1 from artifacts where path=?').get(first.path)).toBeUndefined();
  const restarted = createArtifacts(t.deps);
  try {
    expect(await restarted.scan(t.agentId)).toMatchObject({ added: 0 });
    expect(
      t.db.conn
        .prepare('select count(*) from artifact_untracked where agent_id=?')
        .pluck()
        .get(t.agentId),
    ).toBe(1);
  } finally {
    await restarted.stop();
  }
  await writeFile(first.path, 'owner changed bytes');
  expect(await t.artifacts.scan(t.agentId)).toMatchObject({ added: 1 });
  expect(
    t.db.conn.prepare("select count(*) from artifacts where state='present'").pluck().get(),
  ).toBe(5000);
  expect(await t.artifacts.scan(t.agentId)).toEqual({ added: 0, changed: 0, missing: 0 });
});

it('L14 AC 20: restores explicit tracking even for unchanged files and forgets missing markers', async () => {
  const first = await t.create('one.txt', 'one');
  t.clock.advance(100);
  const second = await t.create('two.txt', 'two');
  t.clock.advance(100);
  seedListing(4998);
  t.db.write(({ conn }) =>
    conn
      .prepare('update artifacts set registered_root=? where registered_root is null')
      .run(join(t.outside.path, 'former')),
  );
  const newest = await t.create('latest.txt', 'latest');
  const markers = () =>
    t.db.conn
      .prepare('select path_hash,fingerprint from artifact_untracked where agent_id=?')
      .all(t.agentId);
  const hash = (path: string) => createHash('sha256').update(path).digest('hex');
  expect(markers()).toEqual([
    { path_hash: hash(first.path), fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/) },
  ]);
  await t.service.track({ agentId: t.agentId, path: first.path }, local);
  expect(markers()).toEqual([expect.objectContaining({ path_hash: hash(second.path) })]);
  await unlink(second.path);
  expect(await t.artifacts.scan(t.agentId)).toEqual({ added: 0, changed: 0, missing: 0 });
  expect(markers()).toEqual([]);
  expect(await readFile(newest.path, 'utf8')).toBe('latest');
});

it('L02 AC 37: drops only the last pruned version ref immediately and keeps v1', async () => {
  const first = await t.create('out.txt', 'base');
  await t.create('out.txt', 'prior');
  const pruned = (await t.get(first.id)).versions[0]?.blobId;
  if (!pruned) throw new Error();
  const path = t.storage.blobs.pathOf(pruned);
  for (let i = 3; i <= 21; i++) await t.create('out.txt', 'change ' + i);
  const { versions } = await t.get(first.id);
  expect(versions).toHaveLength(20);
  expect(versions.at(-1)?.version).toBe(1);
  expect(versions.some((v) => v.version === 2)).toBe(false);
  expect(t.storage.blobs.info(pruned)).toBeUndefined();
  await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' });
  const retained = versions.find((v) => v.version === 3)?.blobId;
  if (!retained) throw new Error();
  const owner = { kind: 'upload', id: t.ids.next('upl') } as const;
  t.db.write((tx) => t.storage.blobs.addRef(tx, retained, owner));
  await t.create('out.txt', 'change 22');
  expect(t.storage.blobs.info(retained)?.refs).toBe(1);
  t.db.write((tx) => t.storage.blobs.removeRef(tx, retained, owner));
  expect(t.storage.blobs.info(retained)?.refs).toBe(0);
});

it('L14 AC 32: coalesces 600 one-second rewrites, finalizes the last digest and omits copies over quota', async () => {
  const file = await t.create('edit.txt', 'baseline');
  const bytes = Buffer.alloc(1_000_000, 65);
  for (let i = 0; i < 600; i++) {
    t.clock.advance(1000);
    bytes.write(i.toString().padStart(4, '0'));
    await writeFile(file.path, bytes);
    await t.artifacts.scan(t.agentId);
  }
  expect((await t.get(file.id)).versions.length).toBeLessThanOrEqual(11);
  t.clock.advance(60_000);
  await t.artifacts.scan(t.agentId);
  const { versions, currentVersion } = await t.get(file.id);
  expect(currentVersion).toBeLessThanOrEqual(11);
  expect(currentVersion).toBeGreaterThan(1);
  expect(versions[0]).toMatchObject({ author: 'external' });
  expect(t.db.conn.prepare('select count(*) from blobs').pluck().get()).toBeLessThanOrEqual(11);
  expect((await t.deps.readBlob(versions[0]?.blobId ?? '', 1_000_000)).equals(bytes)).toBe(true);
  const next = await t.create('edit.txt', 'first');
  expect((await t.create('edit.txt', 'second')).currentVersion).toBe(next.currentVersion + 1);
  await writeFile(file.path, 'extra bytes outside the quota');
  vi.spyOn(t.deps.accounting, 'reserve').mockImplementation(() => {
    throw new KodaError('storage.quota_exceeded');
  });
  await t.artifacts.scan(t.agentId);
  expect((await t.get(file.id)).versions[0]?.blobId).toBeNull();
}, 60_000);

it('L14 AC 16, L02 AC 29: moves the file into private trash, restores it and retains it for exactly 30 days', async () => {
  const first = await t.create('today.md', 'daily');
  const input = { ids: [first.id] };
  const before = t.storage.accounting.summary(t.agentId).usedBytes;
  if (before === null) throw new Error();
  expect((await t.service.delete(input, local)).value.freedBytes).toBe(5);
  expect(t.storage.accounting.summary(t.agentId).usedBytes).toBe(before - 5);
  const trash = join(t.dir, 'trash', 'artifacts', first.id, 'content');
  expect(await readFile(trash, 'utf8')).toBe('daily');
  await t.service.restore(input, local);
  expect(await readFile(first.path, 'utf8')).toBe('daily');
  await t.service.delete(input, local);
  t.clock.advance(30 * 86_400_000 - 1);
  await t.artifacts.retain();
  expect(await readFile(trash, 'utf8')).toBe('daily');
  t.clock.advance(1);
  await t.artifacts.retain();
  await expect(stat(trash)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(t.db.conn.prepare('select id from artifacts where id=?').get(first.id)).toBeUndefined();
});

it('L14 AC 30: restores a 60 MB file without a version copy and never overwrites an intervening file', async () => {
  const path = join(t.root, 'big.md');
  await writeFile(path, Buffer.alloc(60_000_000, 65));
  const value = ArtifactSchema.parse(
    (await t.service.track({ agentId: t.agentId, path }, local)).value,
  );
  const input = { ids: [value.id] };
  await t.service.delete(input, local);
  await writeFile(path, 'external');
  await expect(t.service.restore(input, local)).rejects.toMatchObject({
    code: 'artifact.restore_conflict',
  });
  expect(await readFile(path, 'utf8')).toBe('external');
  await unlink(path);
  await t.service.restore(input, local);
  expect((await stat(path)).size).toBe(60_000_000);
}, 60_000);

it('L25 §2.1 indexes an artifact body once and retains its distinct summary', async () => {
  const paragraph = 'The lighthouse is a useful landmark.';
  const file = await t.create('notes.md', paragraph);
  const hit = async (q: string) =>
    (await t.search.query({ q }, 'local-desktop')).groups[0]?.items[0];
  expect(await hit('lighthouse')).toMatchObject({
    entityId: file.id,
    snippet: paragraph,
    snippetRanges: [[4, 14]],
  });
  const longer = paragraph.repeat(9);
  const long = await t.create('long.md', longer);
  expect(t.artifacts.search.document(long.id)?.body).toBe(longer);
  const other = await t.artifacts.create({
    agentId: t.agentId,
    conversationId: t.conversationId,
    path: 'draft.md',
    content: 'The waves are high.',
    summary: 'Weather bulletin',
  });
  expect((await hit('bulletin'))?.entityId).toBe(other.id);
  expect((await hit('waves'))?.entityId).toBe(other.id);
});

it('L25 §2.1 upgrades a persisted artifact index only once and preserves other sources', async () => {
  t.search.stop();
  const paragraph = 'The lighthouse is a useful landmark.';
  await t.create('notes.md', paragraph);
  const source = t.artifacts.search;
  const old: SearchSource = {
    kind: source.kind,
    topic: source.topic,
    entityIds: source.entityIds,
    document(id) {
      const doc = source.document(id);
      return doc && { ...doc, body: paragraph + '\n' + paragraph };
    },
  };
  const agent: SearchSource = {
    kind: 'agent',
    topic: 'agents',
    entityIds: () => [t.agentId],
    document: () => ({
      title: 'Franklin',
      body: '',
      keywords: '',
      parentId: null,
      hidden: false,
      updatedAt: t.clock.now(),
    }),
  };
  const current = { ...source, document: vi.fn(source.document) };
  let search = t.openSearch(agent, old);
  const hit = async (q: string) => (await search.query({ q }, 'local-desktop')).groups[0]?.items[0];
  try {
    expect((await hit('lighthouse'))?.snippetRanges).toHaveLength(2);
    search.stop();
    search = t.openSearch(agent, current);
    expect((await hit('lighthouse'))?.snippet).toBe(paragraph);
    expect((await hit('franklin'))?.entityId).toBe(t.agentId);
    expect(current.document).toHaveBeenCalledOnce();
    search.stop();
    current.document.mockClear();
    search = t.openSearch(agent, current);
    expect((await hit('lighthouse'))?.snippetRanges).toEqual([[4, 14]]);
    expect((await hit('franklin'))?.entityId).toBe(t.agentId);
    expect(current.document).not.toHaveBeenCalled();
  } finally {
    search.stop();
  }
});

it('L14 AC 23: indexes document text, evicts stale preview cache and removes hits on delete', async () => {
  const file = await t.create('notes.md', 'Before');
  const content = { id: file.id, purpose: 'viewer' as const };
  const q = () => t.search.query({ q: 'aardvark' }, 'local-desktop');
  expect(await t.service.content(content, local)).toMatchObject({ markdown: 'Before' });
  await t.create('notes.md', 'The aardvark');
  expect((await q()).groups[0]?.items[0]?.entityId).toBe(file.id);
  expect(await t.service.content(content, local)).toMatchObject({ markdown: 'The aardvark' });
  expect(await t.service.content({ ...content, version: 1 }, local)).toMatchObject({
    markdown: 'Before',
  });
  await t.service.delete({ ids: [file.id] }, local);
  expect((await q()).groups).toEqual([]);
  expect(
    t.db.conn.prepare("select entity_id from events where name='artifact.deleted'").pluck().get(),
  ).toBe(file.id);
});

it('L14 AC 22: a device receives private image and file references and never receives a desktop frame URL', async () => {
  const image = await t.create(
    'plot.svg',
    '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"><rect width="20" height="10" fill="red"/></svg>',
  );
  const content = await t.service.content({ id: image.id, purpose: 'viewer' }, device);
  expect(content?.type === 'image' && content.src.startsWith('koda-blob://')).toBe(true);
  expect(JSON.stringify(content)).not.toContain('https://');
  const saved = await t.service.download({ id: image.id }, device);
  expect(saved.value).toMatchObject({
    blobId: (await t.get(image.id)).versions[0]?.blobId,
    name: 'plot.svg',
  });
  await expect(t.service.frameUrl({ id: image.id }, device)).rejects.toMatchObject({
    code: 'rpc.forbidden',
  });
});

function desktop() {
  const bridge = {
    open: vi.fn(async (_path: string) => {}),
    reveal: vi.fn(async (_path: string) => {}),
    confirmPage: vi.fn(async (_path: string) => true),
    confirmWorkbook: vi.fn(async (_path: string): Promise<'open' | 'reveal' | 'cancel'> => 'open'),
    openUrl: vi.fn(async (_url: string) => {}),
    trash: vi.fn(async (path: string) => unlink(path)),
    save: vi.fn(async () => join(t.dir, 'saved.md')),
  };
  t.deps.bridge = bridge;
  return bridge;
}
const sheetMime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const macroMime = 'application/vnd.ms-excel.sheet.macroEnabled.12';

function officeProbes() {
  vi.spyOn(t.deps.media, 'probe').mockResolvedValue({ mime: 'application/zip', flags: {} });
  Object.assign(t.deps.media, {
    officeType(extension: string) {
      if (extension === 'xlsx') return sheetMime;
      if (extension === 'xlsm') return macroMime;
      return undefined;
    },
    officeMime(files: readonly { name: string; bytes: Buffer }[]) {
      const entry = files.find((f) => f.name === '[Content_Types].xml');
      const text = entry?.bytes.toString('utf8');
      if (text?.includes('macroEnabled.main+xml')) return macroMime;
      return text?.includes(sheetMime + '.main+xml') ? sheetMime : undefined;
    },
  });
}

it('L14 AC 19: rejects renamed ZIP archives before registration and before an atomic replacement', async () => {
  officeProbes();
  const disguised = join(t.root, 'disguised.xlsx');
  await writeZip(disguised, [{ name: 'data.txt', bytes: Buffer.from('not a workbook') }]);
  await expect(
    t.service.track({ agentId: t.agentId, path: disguised }, local),
  ).rejects.toMatchObject({ code: 'artifact.path_forbidden' });
  const existing = join(t.root, 'target.xlsx');
  await writeFile(existing, 'keep me');
  await expect(t.create('target.xlsx', await readFile(disguised))).rejects.toMatchObject({
    code: 'artifact.path_forbidden',
  });
  expect(await readFile(existing, 'utf8')).toBe('keep me');
  expect(t.db.conn.prepare('select count(*) from artifacts').pluck().get()).toBe(0);
});

it('L14 AC 31: detects the Office package type before opening or changing its extension', async () => {
  officeProbes();
  const bridge = desktop();
  const book = new ExcelJS.Workbook();
  book.addWorksheet('Budget').addRow([1, 2, 3]);
  const sheet = await t.create('data.xlsx', Buffer.from(await book.xlsx.writeBuffer()));
  await t.service.open({ id: sheet.id }, local);
  expect(bridge.open).toHaveBeenCalledWith(sheet.path);
  await expect(t.service.rename({ id: sheet.id, title: 'data.docx' }, local)).rejects.toMatchObject(
    { code: 'artifact.name_invalid' },
  );
  expect(await t.service.content({ id: sheet.id, purpose: 'viewer' }, local)).toMatchObject({
    type: 'sheet',
    sheets: [{ name: 'Budget', rows: [[1, 2, 3]] }],
  });
});

it('L14 AC 31: requires explicit approval to open a macro workbook and verifies its identity again', async () => {
  officeProbes();
  const bridge = desktop();
  const path = join(t.root, 'report.xlsm');
  await writeZip(path, [
    {
      name: '[Content_Types].xml',
      bytes: Buffer.from(
        '<Types><Override ContentType="application/vnd.ms-excel.sheet.macroEnabled.main+xml"/></Types>',
      ),
    },
    { name: 'xl/workbook.xml', bytes: Buffer.from('<workbook/>') },
  ]);
  const sheet = ArtifactSchema.parse(
    (await t.service.track({ agentId: t.agentId, path }, local)).value,
  );
  bridge.confirmWorkbook.mockResolvedValueOnce('cancel');
  await t.service.open({ id: sheet.id }, local);
  expect(bridge.confirmWorkbook).toHaveBeenCalledWith(path);
  expect(bridge.open).not.toHaveBeenCalled();
  bridge.confirmWorkbook.mockResolvedValueOnce('reveal');
  await t.service.open({ id: sheet.id }, local);
  expect(bridge.reveal).toHaveBeenCalledWith(path);
  expect(bridge.open).not.toHaveBeenCalled();
  await t.service.open({ id: sheet.id }, local);
  expect(bridge.open).toHaveBeenCalledWith(path);
  bridge.open.mockClear();
  bridge.confirmWorkbook.mockImplementationOnce(async () => {
    await rename(path, path + '.saved');
    await writeFile(path, await readFile(path + '.saved'));
    return 'open';
  });
  await expect(t.service.open({ id: sheet.id }, local)).rejects.toMatchObject({
    code: 'artifact.path_forbidden',
  });
  expect(bridge.open).not.toHaveBeenCalled();
});

it('L14 AC 18: a changed digest triggers reconciliation and no OS call', async () => {
  const bridge = desktop();
  const file = await t.create('plain.txt', 'first');
  await writeFile(file.path, 'other');
  await t.service.open({ id: file.id }, local);
  expect(bridge.open).not.toHaveBeenCalled();
  expect(bridge.reveal).not.toHaveBeenCalled();
  expect((await t.get(file.id)).currentVersion).toBe(2);
});

it('L14 AC 31: reveals scripts, confirms page navigation and authenticates former roots', async () => {
  const bridge = desktop();
  for (const [name, text] of [
    ['x.js', 'x'],
    ['x.py', 'y'],
    ['note.txt', '#!/bin/sh'],
  ] as const) {
    const { id, path } = await t.create(name, text);
    await t.service.open({ id }, local);
    expect(bridge.reveal).toHaveBeenCalledWith(path);
  }
  expect(bridge.open).not.toHaveBeenCalled();
  const page = await t.create('index.html', '<html>Hi</html>');
  bridge.confirmPage.mockResolvedValueOnce(false);
  await t.service.open({ id: page.id }, local);
  expect(bridge.confirmPage).toHaveBeenCalledWith(page.path);
  expect(bridge.open).not.toHaveBeenCalled();
  await t.service.open({ id: page.id }, local);
  expect(bridge.open).toHaveBeenCalledWith(page.path);
  const file = await t.create('report.pdf', '%PDF-1.5');
  t.location.current = join(t.outside.path, 'changed');
  await mkdir(t.location.current);
  await t.service.open({ id: file.id }, local);
  expect(bridge.open).toHaveBeenCalledWith(file.path);
  t.db.write(({ conn }) =>
    conn.prepare("update artifacts set registered_proof='foreign' where id=?").run(file.id),
  );
  await expect(t.service.open({ id: file.id }, local)).rejects.toMatchObject({
    code: 'artifact.path_forbidden',
  });
});

it('renames without clobbering, restores a pinned version and invokes OS trash only after validation', async () => {
  const bridge = desktop();
  const file = await t.create('notes.md', 'hello');
  await t.create('notes.md', 'updated');
  await writeFile(join(t.root, 'existing.md'), 'keep me');
  await expect(t.service.rename({ id: file.id, title: 'CON.txt' }, local)).rejects.toMatchObject({
    code: 'artifact.name_invalid',
  });
  await expect(
    t.service.rename({ id: file.id, title: 'existing.md' }, local),
  ).rejects.toMatchObject({ code: 'artifact.name_taken' });
  const renamed = await t.service.rename({ id: file.id, title: 'plans.md' }, local);
  expect(renamed.value.path).toBe(join(t.root, 'plans.md'));
  await t.service.restoreVersion({ id: file.id, version: 1 }, local);
  expect(await readFile(renamed.value.path, 'utf8')).toBe('hello');
  expect((await t.get(file.id)).versions[0]?.author).toBe('user');
  await t.service.delete({ ids: [file.id] }, local);
  expect(bridge.trash).toHaveBeenCalledWith(renamed.value.path);
  expect(await readFile(join(t.root, 'existing.md'), 'utf8')).toBe('keep me');
});

it('L14 AC 11: a recursive watcher records a real outside edit within two seconds, then follows a new output folder', async () => {
  delete t.deps.watch;
  await t.artifacts.start();
  const first = await t.create('sub/notes.md', 'before');
  await writeFile(first.path, 'after edit');
  await vi.waitFor(
    async () => {
      t.clock.advance(500);
      expect((await t.get(first.id)).versions[0]).toMatchObject({ author: 'external', version: 2 });
    },
    { timeout: 2000, interval: 40 },
  );
  t.location.current = join(t.outside.path, 'second');
  await mkdir(t.location.current);
  await t.artifacts.refresh(t.agentId);
  await writeFile(join(t.root, 'old.md'), 'ignored');
  await writeFile(join(t.location.current, 'new.md'), 'new');
  await vi.waitFor(
    async () => {
      t.clock.advance(500);
      expect((await t.list()).items.map((item) => item.title).sort()).toEqual([
        'new.md',
        'notes.md',
      ]);
    },
    { timeout: 2000, interval: 40 },
  );
}, 60_000);

it('L14 AC 24: exposes degraded freshness and discovers a file at the ten-minute fallback scan', async () => {
  t.deps.watch = () => {
    throw Object.assign(new Error(), { code: 'ENOSPC' });
  };
  await t.artifacts.start();
  const first = await t.list();
  expect(first.liveUpdates).toBe(false);
  await writeFile(join(t.root, 'later.md'), 'hello');
  t.clock.advance(599_999);
  expect(t.db.conn.prepare('select count(*) from artifacts').pluck().get()).toBe(0);
  t.clock.advance(1);
  await vi.waitFor(() =>
    expect(t.db.conn.prepare('select count(*) from artifacts').pluck().get()).toBe(1),
  );
});

it('L14 §5.7: boot retries a denied root inspection and stops the recovered watch at shutdown', async () => {
  const original = await t.create('notes.md', 'owner');
  const close = vi.fn();
  const open = vi.fn(() => close);
  t.deps.watch = open;
  vi.spyOn(t.deps.files, 'withDirectory').mockRejectedValueOnce(new KodaError('guardrail.denied'));
  await t.artifacts.start();
  expect((await t.get(original.id)).state).toBe('present');
  t.clock.advance(599_999);
  expect(open).not.toHaveBeenCalled();
  t.clock.advance(1);
  await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(1));
  await t.artifacts.stop();
  expect(close).toHaveBeenCalledTimes(1);
  t.clock.advance(600_000);
  expect(open).toHaveBeenCalledTimes(1);
});

describe('files that an agent of a host made', () => {
  const body = Buffer.from('remote');
  const blobId = `blb_${createHash('sha256').update(body).digest('hex')}` as const;
  const setupHost = () => {
    const file: LinkArtifact = {
      id: t.ids.next('art') as LinkArtifact['id'],
      ...{ name: 'plan.md', summary: 'What comes next' },
      ...{ version: 1, blobId, sizeBytes: body.length },
    };
    const from = {
      ...{ hostId: t.ids.next('hst'), sessionId: t.sessionId },
      ...{ conversationId: t.conversationId, agentId: t.agentId, runId: t.ids.next('run') },
    };
    const keep = (files: LinkArtifact[], more: Partial<typeof from> = {}) =>
      t.db.write((tx) => t.artifacts.mirrored.keep(tx, { ...from, ...more }, files));
    const read = vi.fn(async () => Readable.from([body]));
    t.deps.hosts = { read };
    return { file, keep, read };
  };
  const view = (id: LinkArtifact['id']) => t.service.content({ id, purpose: 'viewer' }, local);

  it('L14 AC 25: a page with the id of a local file changes nothing, and a new one is on the host', async () => {
    const localFile = await t.create('local.md', 'hello');
    const { file, keep, read } = setupHost();
    expect(() => keep([file, { ...file, id: localFile.id as LinkArtifact['id'] }])).toThrow();
    expect((await t.list()).items.map((item) => item.id)).toEqual([localFile.id]);
    keep([file]);
    expect(await t.get(file.id)).toMatchObject({
      ...{ onHost: true, type: 'markdown', summary: 'What comes next' },
      origin: { kind: 'conversation', id: t.conversationId },
    });
    expect(read).not.toHaveBeenCalled();
    delete t.deps.hosts;
    await expect(view(file.id)).rejects.toMatchObject({ code: 'host.offline' });
    t.deps.hosts = { read };
    read.mockRejectedValueOnce(new KodaError('host.offline'));
    await expect(view(file.id)).rejects.toMatchObject({ code: 'host.offline' });
    read.mockRejectedValueOnce(new KodaError('blob.not_found'));
    await expect(view(file.id)).rejects.toMatchObject({ code: 'artifact.no_version_copy' });
    expect(await view(file.id)).toMatchObject({ type: 'markdown', markdown: 'remote' });
    expect((await t.get(file.id)).onHost).toBeUndefined();
    expect((await t.get(localFile.id)).path).toBe(localFile.path);
  });

  it('L14 §5.6: a later session of that agent shows a newer version, and nobody else may', async () => {
    const { file, keep } = setupHost();
    keep([file]);
    keep([{ ...file, version: 2, name: 'better.md' }], { sessionId: t.ids.next('ses') });
    expect(await t.get(file.id)).toMatchObject({ title: 'better.md', currentVersion: 2 });
    keep([file]);
    expect(await t.get(file.id)).toMatchObject({ title: 'better.md', currentVersion: 2 });
    for (const other of [{ hostId: t.ids.next('hst') }, { agentId: t.ids.next('agt') }])
      expect(() => keep([{ ...file, version: 3 }], other)).toThrow('artifact.path_forbidden');
    for (const name of ['../plan.md', 'a/b.md', 'plan.exe', 'plan', 'nul.md', '.md'])
      expect(() => keep([{ ...file, version: 3, name }]), name).toThrow('artifact.path_forbidden');
    expect(await t.get(file.id)).toMatchObject({ currentVersion: 2 });
  });

  it('L14 §5.6: a host tells of its own files only', async () => {
    const own = await t.create('own.md', 'hello');
    const { file, keep } = setupHost();
    keep([file]);
    const unknown = t.ids.next('art');
    expect(t.artifacts.mirrored.of([own.id, own.id, file.id, unknown])).toMatchObject([
      { id: own.id, name: 'own.md', version: 1, sizeBytes: 5 },
    ]);
  });
});

it('revalidates an old-folder identity even when both the inode column and same-length file are replaced', async () => {
  const bridge = desktop();
  const item = await t.create('old.txt', 'same bytes');
  t.location.current = join(t.outside.path, 'new-output');
  await mkdir(t.location.current);
  await rename(item.path, join(t.root, 'retained.txt'));
  await writeFile(item.path, 'same bytes');
  const fresh = await stat(item.path);
  t.db.write(({ conn }) =>
    conn
      .prepare('update artifacts set file_key=? where id=?')
      .run(String(fresh.dev) + ':' + String(fresh.ino), item.id),
  );
  await expect(t.service.open({ id: item.id }, local)).rejects.toMatchObject({
    code: 'artifact.path_forbidden',
  });
  expect(bridge.open).not.toHaveBeenCalled();
});

it('streams a verified current file without a version copy to the principal-bound temporary download', async () => {
  const bytes = 'no permanent copy';
  const path = join(t.root, 'download.md');
  await writeFile(path, bytes);
  vi.spyOn(t.deps.accounting, 'reserve').mockImplementationOnce(() => {
    throw new KodaError('storage.quota_exceeded');
  });
  const value = ArtifactSchema.parse(
    (await t.service.track({ agentId: t.agentId, path }, local)).value,
  );
  expect((await t.get(value.id)).versions[0]?.blobId).toBeNull();
  const download = vi.fn(async (input: { source: Readable }) => {
    const chunks: Buffer[] = [];
    for await (const chunk of input.source) chunks.push(chunk as Buffer);
    expect(Buffer.concat(chunks).toString()).toBe(bytes);
    return 'blb_' + createHash('sha256').update(bytes).digest('hex');
  });
  Object.assign(t.deps, { download });
  const result = await t.service.download({ id: value.id }, device);
  expect(result.value).toMatchObject({ sizeBytes: bytes.length, name: 'download.md' });
  expect(download).toHaveBeenCalledWith(
    expect.objectContaining({ artifactId: value.id, version: 1, principal: device.principal }),
  );
  await t.create('download.md', 'new');
  await expect(t.service.download({ id: value.id, version: 1 }, device)).rejects.toMatchObject({
    code: 'artifact.no_version_copy',
  });
});

it('L14 §6: hides an unmounted output, preserves former roots and reattaches after a degraded scan', async () => {
  const former = await t.create('former.md', 'old root');
  const next = join(t.outside.path, 'mounted');
  t.location.current = next;
  await mkdir(next);
  const file = await t.create('visible.md', 'current root');
  const detached = join(t.outside.path, 'disconnected');
  await rename(next, detached);
  await t.artifacts.start();
  const result = await t.list();
  expect(result.liveUpdates).toBe(false);
  expect(result.items.map((item) => item.id)).toEqual([former.id]);
  expect((await t.get(file.id)).state).toBe('missing');
  await rename(detached, next);
  t.clock.advance(600_000);
  await vi.waitFor(async () => expect((await t.get(file.id)).state).toBe('present'));
  expect((await t.get(file.id)).versions).toHaveLength(1);
});

it('applies the same former-folder identity check to delete, restore and remote downloads', async () => {
  const old = await t.create('old.md', 'oldest');
  await t.create('old.md', 'same bytes');
  const unversioned = join(t.root, 'live.md');
  await writeFile(unversioned, 'same content');
  vi.spyOn(t.deps.accounting, 'reserve').mockImplementationOnce(() => {
    throw new KodaError('storage.quota_exceeded');
  });
  const live = ArtifactSchema.parse(
    (await t.service.track({ agentId: t.agentId, path: unversioned }, local)).value,
  );
  const download = vi.spyOn(t.deps, 'download');
  t.location.current = join(t.outside.path, 'new-output');
  await mkdir(t.location.current);
  for (const path of [old.path, unversioned]) {
    await rename(path, path + '.old');
    await writeFile(path, await readFile(path + '.old'));
  }
  const denied = { code: 'artifact.path_forbidden' };
  await expect(t.service.download({ id: live.id }, device)).rejects.toMatchObject(denied);
  expect(download).not.toHaveBeenCalled();
  await expect(t.service.restoreVersion({ id: old.id, version: 1 }, local)).rejects.toMatchObject(
    denied,
  );
  await expect(t.service.delete({ ids: [old.id] }, local)).rejects.toMatchObject(denied);
  expect(await readFile(old.path, 'utf8')).toBe('same bytes');
  expect((await t.get(old.id)).state).toBe('present');
});

it('L14 §5.9: exposes only eligible siblings to the frame and rechecks bytes through a verified handle', async () => {
  const page = await t.create('index.html', '<p>Title</p>');
  const css = join(t.root, 'style.css');
  await writeFile(css, 'a {}');
  await writeFile(join(t.root, '.gitignore'), 'private.css');
  await writeFile(join(t.root, 'private.css'), 'x');
  await writeFile(join(t.root, '.hidden.txt'), 'x');
  await mkdir(join(t.root, 'external'));
  await writeFile(join(t.root, 'external', 'account.md'), 'x');
  const url = 'koda-artifact://issued/index.html';
  t.deps.frames = {
    async url(input) {
      const names: string[] = [];
      for await (const file of input.files()) {
        names.push(file.name);
        expect((await file.read(4)).toString()).toBe('a {}');
        await writeFile(css, 'substitution');
        await expect(file.read(16)).rejects.toMatchObject({ code: 'artifact.path_forbidden' });
      }
      expect(names).toEqual(['style.css']);
      return url;
    },
    async inline(input) {
      return { blobId: input.blobId, omitted: ['external'] };
    },
    async resolve() {
      return null;
    },
  };
  expect(await t.service.frameUrl({ id: page.id }, local)).toEqual({ url });
  expect(await t.service.content({ id: page.id, purpose: 'viewer' }, device)).toMatchObject({
    omitted: ['external'],
  });
});

function wireFrames() {
  const pages = new Map<string, Uint8Array>();
  const tokens = seededRandom(17);
  const check = vi.fn();
  const runtime = createArtifactFrames({
    ...t.deps,
    random: (size) => Buffer.from(Array.from({ length: size }, () => Math.floor(tokens() * 256))),
    inlinePage: async ({ make, check }) => {
      const { data, omitted } = await make();
      check();
      const blobId = 'blb_' + createHash('sha256').update(data).digest('hex');
      pages.set(blobId, data);
      return { blobId, omitted };
    },
    mcpResource: async (uri) =>
      uri === 'ui://widget'
        ? {
            html: '<p>Widget</p>',
            connectDomains: ['https://allowed.test'],
            check,
          }
        : null,
  });
  t.deps.frames = runtime;
  return { runtime, pages, check };
}

it('L14 AC 15, L14 AC 35: freezes an authorized page at mint and expires the token and spill together', async () => {
  wireFrames();
  const page = await t.create('index.html', '<p>Page 1</p>');
  const css = join(t.root, 'style.css');
  await writeFile(css, 'body{color:red}');
  const media = join(t.root, 'demo.mp4');
  await writeFile(media, Buffer.alloc(900_000, 31));
  await writeFile(join(t.root, '.env'), 'inaccessible');
  await mkdir(join(t.root, 'external', 'cnv'), { recursive: true });
  await writeFile(join(t.root, 'external', 'cnv', 'x.txt'), 'inaccessible');
  await expect(t.service.frameUrl({ id: page.id }, device)).rejects.toMatchObject({
    code: 'rpc.forbidden',
  });
  const { url } = await t.service.frameUrl({ id: page.id }, local);
  expect(url).toMatch(/^koda-artifact:\/\/[0-9a-f]{32}\/index\.html$/);
  const token = new URL(url).host;
  const read = (path: string, offset = 0, clientId: string = local.clientId, entry = false) =>
    t.artifacts.resolveFrame({ token, path, clientId, entry, offset });
  await writeFile(css, 'changed');
  await writeFile(media, Buffer.alloc(100, 64));
  await writeFile(join(t.root, 'late.png'), 'late');
  const original = await read('style.css');
  expect(Buffer.from(original?.data ?? '', 'base64').toString()).toEqual('body{color:red}');
  const entry = await read('index.html', 0, local.clientId, true);
  expect(Buffer.from(entry?.data ?? '', 'base64').toString()).toBe('<p>Page 1</p>');
  expect(entry?.mime).toBe('text/html');
  expect(await readdir(join(t.dir, 'cache', 'artifact-frames'))).toEqual([]);
  const chunk = await read('demo.mp4', 230_567);
  expect(chunk?.size).toBe(900_000);
  expect(Buffer.from(chunk?.data ?? '', 'base64').equals(Buffer.alloc(262_144, 31))).toBe(true);
  for (const path of [
    '../style.css',
    'style.css/..',
    '.env',
    'external/cnv/x.txt',
    'late.png',
    'folder/../style.css',
    '%2e%2e/style.css',
    '/style.css',
    'style.css\\',
  ]) {
    expect(await read(path)).toBeNull();
  }
  expect(await read('style.css', 0, local.clientId, true)).toBeNull();
  expect(await read('style.css', 0, 'foreign')).toBeNull();
  expect(await read('style.css', -1)).toBeNull();
  expect(await read('style.css', 16)).toBeNull();
  expect(await t.artifacts.resolveFrame({ token, path: 'index.html' })).toBeNull();
  t.clock.advance(600_000);
  expect(await read('style.css')).toBeNull();
  expect(await read('demo.mp4')).toBeNull();
});

it('L14 AC 35: revokes a snapshot if a live owner disappears', async () => {
  wireFrames();
  const page = await t.create('index.html', '<p>Page</p>');
  const { url } = await t.service.frameUrl({ id: page.id }, local);
  const query = { token: new URL(url).host, path: 'index.html', clientId: local.clientId };
  expect(await t.artifacts.resolveFrame(query)).not.toBeNull();
  await t.service.delete({ ids: [page.id] }, local);
  expect(await t.artifacts.resolveFrame(query)).toBeNull();
});

it('L03 AC 55: resolves only an authorized MCP resource in its issuing client with a fresh policy', async () => {
  const { runtime, check } = wireFrames();
  const request = { kind: 'mcp-app', mcpResource: 'ui://widget' } as const;
  await expect(t.artifacts.frames.register(request, device)).rejects.toMatchObject({
    code: 'rpc.forbidden',
  });
  await expect(
    t.artifacts.frames.register({ ...request, mcpResource: 'ui://never' }, local),
  ).rejects.toMatchObject({ code: 'rpc.forbidden' });
  const {
    value: { url },
  } = await t.artifacts.frames.register(request, local);
  const id = new URL(url).host;
  expect(await runtime.resolveMcp({ id })).toBeNull();
  expect(await runtime.resolveMcp({ id, clientId: 'other' })).toBeNull();
  const result = await runtime.resolveMcp({ id, clientId: local.clientId });
  expect(result).toMatchObject({ connectDomains: ['https://allowed.test'], kind: 'mcp-app' });
  expect(Buffer.from(result?.data ?? '', 'base64').toString()).toBe('<p>Widget</p>');
  expect(await runtime.resolveMcp({ id, clientId: local.clientId })).toBeNull();
  const touch = { id, clientId: local.clientId, action: 'touch' } as const;
  t.clock.advance(580_000);
  expect(await runtime.resolveMcp(touch)).toMatchObject({ data: '' });
  t.clock.advance(580_000);
  expect(await runtime.resolveMcp(touch)).toMatchObject({ data: '' });
  check.mockImplementation(() => {
    throw new KodaError('rpc.forbidden');
  });
  expect(await runtime.resolveMcp(touch)).toBeNull();
});

it('L03 AC 55: leases end after unmount or a missed heartbeat, even on a lost window', async () => {
  const { runtime } = wireFrames();
  for (const unmount of [true, false]) {
    const {
      value: { url },
    } = await t.artifacts.frames.register({ kind: 'mcp-app', mcpResource: 'ui://widget' }, local);
    const request = { id: new URL(url).host, clientId: local.clientId };
    expect(await runtime.resolveMcp(request)).not.toBeNull();
    if (unmount) {
      t.clock.advance(500_000);
      expect(await runtime.resolveMcp({ ...request, action: 'unmount' })).toMatchObject({
        data: '',
      });
      expect(await runtime.resolveMcp({ ...request, action: 'touch' })).toBeNull();
    }
    t.clock.advance(600_000);
    expect(await runtime.resolveMcp(request)).toBeNull();
    expect(await runtime.resolveMcp({ ...request, action: 'touch' })).toBeNull();
  }
});

it('L14 AC 26: bounds expansion and reports stylesheet cycles and dynamic loads without executing scripts', async () => {
  const { pages } = wireFrames();
  const page = await t.create(
    'dyn.html',
    '<link rel="stylesheet" href="base.css"><img src="a.png"><img src="b.png"><script>fetch("runtime.json"); image.src=compute()</script>',
  );
  await writeFile(join(t.root, 'base.css'), '@import "base.css";');
  for (const name of ['a.png', 'b.png'])
    await writeFile(join(t.root, name), Buffer.alloc(4_000_000));
  const view = await t.service.content({ id: page.id, purpose: 'viewer' }, device);
  if (view?.type !== 'page' || !view.blobId) throw new Error('Expected page');
  const document = pages.get(view.blobId);
  expect(document?.byteLength).toBeLessThanOrEqual(10_000_000);
  expect(document?.byteLength).toBeGreaterThan(4_000_000);
  expect(view.omitted).toEqual(
    expect.arrayContaining(['base.css', 'b.png', 'runtime.json', '[dynamic]']),
  );
});

it('L14 AC 26, L14 AC 35: inlines local CSS, JS and media without reading oversized or forbidden siblings', async () => {
  const { pages, runtime } = wireFrames();
  const page = await t.create(
    'index.html',
    '<!doctype html><html><head><link rel="stylesheet" href="style.css"></head><body><img src="logo.png"><script src="app.js"></script></body></html>',
  );
  await writeFile(join(t.root, 'style.css'), '@import "theme.css"; body{background:url(logo.png)}');
  await writeFile(join(t.root, 'theme.css'), 'p{color:navy}');
  await writeFile(join(t.root, 'app.js'), 'globalThis.ran=1');
  await writeFile(join(t.root, 'logo.png'), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const view = await t.service.content({ id: page.id, purpose: 'viewer' }, device);
  if (view?.type !== 'page' || !view.blobId) throw new Error('Expected page');
  expect(view.omitted).toEqual([]);
  const html = Buffer.from(pages.get(view.blobId) ?? []).toString();
  expect(html.startsWith('<script>' + FRAME_BOOTSTRAP + '</script>')).toBe(true);
  expect(html).toContain('globalThis.ran=1');
  expect(html).toContain('data:image/png;base64,iVBORw0KGgo=');
  expect(html).toContain('p{color:navy}');
  expect(html).not.toContain('@import');
  const registered = await t.artifacts.frames.register(
    { kind: 'artifact', artifactVersionId: { id: page.id, version: 1 } },
    local,
  );
  const frame = await runtime.resolveMcp({
    id: new URL(registered.value.url).host,
    clientId: local.clientId,
  });
  expect(frame).toMatchObject({ kind: 'artifact', connectDomains: [] });
  const second = await t.create(
    'second.html',
    '<p>Text</p><video src="huge.mp4"></video><img src="../secret.txt"><img src=".env"><img src="external/cnv/x.txt">',
  );
  await writeFile(join(t.root, 'huge.mp4'), Buffer.alloc(6_000_000));
  await writeFile(join(t.root, '.env'), 'never');
  await mkdir(join(t.root, 'external', 'cnv'), { recursive: true });
  await writeFile(join(t.root, 'external', 'cnv', 'x.txt'), 'never');
  const spy = vi.spyOn(t.deps.files, 'openFile');
  const omitted = await t.service.content({ id: second.id, purpose: 'viewer' }, device);
  expect(omitted).toMatchObject({
    omitted: expect.arrayContaining(['huge.mp4', '../secret.txt', '.env', 'external/cnv/x.txt']),
  });
  expect(spy.mock.calls.some(([, path]) => /huge\.mp4|secret\.txt|\.env|x\.txt/.test(path))).toBe(
    false,
  );
});

function deleting() {
  t.db.write(({ conn }) =>
    conn.prepare("update agents set state='deleting' where id=?").run(t.agentId),
  );
}

it('L10 §5.4: moves only authenticated files from a deleting owner and survives retry', async () => {
  const bridge = desktop();
  const good = await t.create('safe.md', 'headquarters');
  const changed = await t.create('edit.md', 'first');
  const replaced = await t.create('replaced.md', 'same');
  const forged = await t.create('forged.md', 'invalid');
  await writeFile(join(t.root, 'other.md'), 'untracked');
  await writeFile(changed.path, 'user bytes');
  await rename(replaced.path, replaced.path + '.old');
  await writeFile(replaced.path, 'same');
  t.db.write(({ conn }) =>
    conn.prepare("update artifacts set registered_proof='forged' where id=?").run(forged.id),
  );
  await t.artifacts.trashAgent(t.agentId);
  expect(bridge.trash).not.toHaveBeenCalled();
  deleting();
  await t.artifacts.trashAgent(t.agentId);
  await t.artifacts.trashAgent(t.agentId);
  expect(bridge.trash).toHaveBeenCalledExactlyOnceWith(good.path);
  expect(await readFile(changed.path, 'utf8')).toBe('user bytes');
  expect(await readFile(replaced.path, 'utf8')).toBe('same');
  expect(await readFile(forged.path, 'utf8')).toBe('invalid');
  expect(await readFile(join(t.root, 'other.md'), 'utf8')).toBe('untracked');
  expect((await t.search.query({ q: 'headquarters' }, 'local-desktop')).groups).not.toEqual([]);
  releaseOwner();
  expect((await t.search.query({ q: 'headquarters' }, 'local-desktop')).groups).toEqual([]);
});

function releaseOwner() {
  t.db.write((tx) => {
    t.artifacts.releaseAgent(tx, t.agentId);
    tx.conn.prepare('delete from artifacts where agent_id=?').run(t.agentId);
  });
}

it('L10 §5.4: keeps headless trash across a completed agent cascade and verifies the receipt at day 30', async () => {
  const intact = await t.create('private.md', 'recoverable');
  const swapped = await t.create('replacement.md', 'keep changed bytes');
  const tampered = await t.create('changed.md', 'hold for review');
  const path = (id: string, name = 'content') => join(t.dir, 'trash', 'artifacts', id, name);
  const version = (await t.get(intact.id)).versions[0];
  deleting();
  await t.artifacts.trashAgent(t.agentId);
  await t.artifacts.trashAgent(t.agentId);
  await expect(stat(intact.path)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await readFile(path(intact.id), 'utf8')).toBe('recoverable');
  releaseOwner();
  expect(t.storage.blobs.info(version?.blobId ?? '')?.refs).toBe(0);
  await rename(path(swapped.id), path(swapped.id, 'previous'));
  await writeFile(path(swapped.id), 'keep changed bytes');
  await writeFile(path(tampered.id, 'receipt.json'), '{}');
  await t.artifacts.stop();
  const restarted = createArtifacts(t.deps);
  try {
    t.clock.advance(30 * 86_400_000 - 1);
    await restarted.retain();
    expect(await readFile(path(intact.id), 'utf8')).toBe('recoverable');
    t.clock.advance(1);
    await restarted.retain();
    await expect(stat(path(intact.id))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(path(swapped.id), 'utf8')).toBe('keep changed bytes');
    expect(await readFile(path(tampered.id), 'utf8')).toBe('hold for review');
  } finally {
    await restarted.stop();
  }
});

it('L10 §6: keeps files when OS trash refuses or the owner proof is unavailable', async () => {
  const bridge = desktop();
  const item = await t.create('locked.md', 'preserve');
  deleting();
  bridge.trash.mockRejectedValueOnce(new Error());
  await t.artifacts.trashAgent(t.agentId);
  expect(bridge.trash).toHaveBeenCalledWith(item.path);
  expect(await readFile(item.path, 'utf8')).toBe('preserve');
  t.deps.bridge = null;
  t.deps.authority.issue = () => null;
  await t.artifacts.trashAgent(t.agentId);
  expect(await readFile(item.path, 'utf8')).toBe('preserve');
});

it('L14 §5.10: preserves unverified trash after restoring a verified copy without blocking retention', async () => {
  const item = await t.create('recovered.txt', 'verified blob');
  const pending = await t.create('remaining.txt', 'hold for review');
  const clean = await t.create('old.txt', 'expire');
  const root = join(t.dir, 'trash', 'artifacts');
  await t.service.delete({ ids: [item.id, pending.id, clean.id] }, local);
  for (const id of [item.id, pending.id]) await writeFile(join(root, id, 'receipt.json'), '{}');
  await expect(t.service.restore({ ids: [item.id] }, local)).resolves.toMatchObject({
    value: [{ id: item.id, state: 'present' }],
  });
  expect(await readFile(item.path, 'utf8')).toBe('verified blob');
  expect(await readFile(join(root, item.id, 'content'), 'utf8')).toBe('verified blob');
  t.clock.advance(30 * 86_400_000);
  await t.artifacts.retain();
  expect(await readFile(join(root, pending.id, 'content'), 'utf8')).toBe('hold for review');
  await expect(stat(join(root, clean.id, 'content'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('L02 AC 29: storage wipe removes the real headless trash tree, leaving external files untouched', async () => {
  const file = await t.create('removed.md', 'retained bytes');
  await t.service.delete({ ids: [file.id] }, local);
  const trash = join(t.dir, 'trash', 'artifacts', file.id, 'content');
  expect(await readFile(trash, 'utf8')).toBe('retained bytes');
  await writeFile(join(t.root, 'untouched.txt'), 'untouched');
  await t.artifacts.stop();
  await t.storage.service.wipe({ alsoWorkspaceFiles: false });
  await expect(stat(join(t.dir, 'trash'))).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await readFile(join(t.root, 'untouched.txt'), 'utf8')).toBe('untouched');
});
