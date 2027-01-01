import { createHash } from 'node:crypto';
import ExcelJS from 'exceljs';
import sharp from 'sharp';
import { pdf } from '../../../../test/fixtures/pdf';
import { createMediaWorker } from '../../uploads';
import { imageForStep, type FileMedia } from './media';
import {
  constants,
  existsSync,
  mkdirSync,
  readFileSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createArtifacts, type ArtifactRootProof, type ArtifactsModule } from '../../artifacts';
import { openVerified, recheckDir, rootsGuard, withDir } from '../../workspace';
import { createKernelMeta, createEventStore } from '../../db';
import { migratedTestDb, MIGRATIONS, type MigratedTestDb } from '../../db/testing';
import { createDomainBus, KodaError, seededRandom, realClock } from '../../kernel';
import { tempDir } from '../../kernel/testing';
import { createKeyedMutex, createStorage, type Storage } from '../../storage';
import { toolHarness, type ToolHarness } from '../testing/harness';
import { createReadLedger, fileTools } from './catalogue';

const limit = 100 * 1024 * 1024;
let t: MigratedTestDb, h: ToolHarness, disk: Storage;
let output: string | null;
let workspace: ReturnType<typeof tempDir>;
let catalog: ArtifactsModule;
const register = vi.fn<ArtifactsModule['register']>();
const scan = vi.fn<ArtifactsModule['scan']>();
let workspaceLimit = 2 ** 30;
let media: FileMedia;
const worker = createMediaWorker({ clock: realClock });
function makeCatalog() {
  const proof = (value: ArtifactRootProof) =>
    createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const env = (root: string) => ({
    platform: process.platform,
    procRoot: '/proc',
    guard: rootsGuard({ writeRoots: [root], readRoots: [], denylist: [] }),
  });
  const unavailable = async (): Promise<never> => {
    throw new KodaError('core.no_host');
  };
  return createArtifacts({
    ...t,
    dataDir: t.dir,
    blobs: disk.blobs,
    accounting: disk.accounting,
    events: h.events,
    domainBus: createDomainBus(),
    mutex: createKeyedMutex(),
    agents: {
      ids: () => [h.agentId],
      output: () => output ?? undefined,
      name: () => 'Ada',
      assertAccess() {},
    },
    authority: { issue: proof, accepts: (p, tag) => proof(p) === tag },
    files: {
      review: () => 'allow',
      openFile: (root, path, access) => openVerified(env(root), path, access, constants.O_RDONLY),
      withDirectory(root, path, access, fn) {
        const conf = env(root);
        return withDir(conf, path, access, (dir) => fn(dir, () => recheckDir(conf, dir, access)));
      },
    },
    taint: { tainted: () => false, markFile() {} },
    media: {
      officeType: () => undefined,
      officeMime: () => undefined,
      probe: async () => ({ mime: 'text/plain', flags: {} }),
    },
    bridge: null,
    download: unavailable,
    readBlob: unavailable,
    imageUrl: (id) => 'koda-blob://' + id,
    watch: () => () => {},
  });
}
beforeEach(() => {
  t = migratedTestDb();
  workspace = tempDir();
  h = toolHarness({ ...t, dir: workspace.path });
  output = join(h.scopes.root, 'out');
  mkdirSync(output);
  const meta = createKernelMeta(t);
  t.db.write((tx) => meta.set(tx, 'instance.id', t.ids.ulid()));
  disk = createStorage({
    ...t,
    meta,
    events: createEventStore(t),
    domainBus: createDomainBus(),
    random: seededRandom(5),
    randomToken: () => t.ids.ulid(),
    appVersion: 'test',
    dataDir: t.dir,
    osTmpDir: workspace.path,
    migrations: MIGRATIONS,
    bridge: {
      call: async () => {
        throw new KodaError('core.no_host');
      },
    },
    restart: { request() {} },
    freeDiskBytes: () => undefined,
    settings: {
      workspaceFolder: async () => workspace.path,
      workspaceFolderSync: () => workspace.path,
      backupAuto: () => false,
      backupKeep: () => 1,
      workspaceLimitBytes: () => workspaceLimit,
    },
    vectorBytes: () => ({ memory: 0, knowledge: 0 }),
    agentFolders: () => ({ outputDir: output ?? '', restrictToOutputDir: true, extraDirs: [] }),
  });
  catalog = makeCatalog();
  workspaceLimit = 2 ** 30;
  register.mockReset().mockResolvedValue(null);
  scan.mockReset().mockResolvedValue({ added: 0, changed: 0, missing: 0 });
  const owner = {
    db: t.db,
    accounting: disk.accounting,
    artifacts: { register, scan },
    outputDir: () => output,
  };
  media = {
    db: t.db,
    media: worker,
    blobs: disk.blobs,
    readBlob: async (id, limit) => {
      const info = disk.blobs.resolve(id);
      if (!info || info.size > limit || (await disk.blobs.verify(id)) !== 'ok')
        throw new KodaError('blob.not_found');
      return readFileSync(info.path);
    },
  };
  const files = {
    media: () => media,
    ledger: createReadLedger(),
    results: h.results,
    taint: h.taint.taint,
    output: () => owner,
  };
  for (const spec of fileTools(files)) h.registry.register(spec);
  h.registry.sync();
});
afterEach(async () => {
  await worker.close();
  await catalog.stop();
  disk.stop();
  await disk.runner.stop();
  t.close();
  workspace.cleanup();
});
const call = (name: string, args: unknown) =>
  h.pipeline.run(h.call(name, args), new AbortController().signal);
const used = () => disk.accounting.summary(h.agentId).usedBytes;
function restrict() {
  t.db.write((tx) => {
    tx.conn.prepare('update agents set storage_limit_bytes=? where id=?').run(limit, h.agentId);
    disk.accounting.onLimitChanged(tx, h.agentId);
  });
}
it('L08 AC 27: actual storage admits creation and an overwrite, refuses excess growth before mutation', async () => {
  restrict();
  const filler = join(output!, 'occupied');
  writeFileSync(filler, '');
  truncateSync(filler, limit - 6);
  const path = 'out/log.md';
  expect(await call('write_file', { path, content: 'á' })).toMatchObject({ status: 'done' });
  expect(register).toHaveBeenCalledWith({
    path: join(output!, 'log.md'),
    agentId: h.agentId,
    author: 'agent',
    runId: h.runId,
    conversationId: h.conversationId,
    conversationLabel: 'Ada',
    external: false,
  });
  expect(used()).toBe(limit - 4);
  expect((await call('write_file', { path, content: 'ábcde' })).status).toBe('done');
  expect(used()).toBe(limit);
  expect((await call('write_file', { path, content: 'ábcdef' })).errorCode).toBe(
    'guardrail.storage_full',
  );
  expect((await call('write_file', { path: 'out/another.txt', content: 'a' })).errorCode).toBe(
    'guardrail.storage_full',
  );
  expect(readFileSync(join(output!, 'log.md'), 'utf8')).toBe('ábcde');
  expect(existsSync(join(output!, 'another.txt'))).toBe(false);
  expect(register).toHaveBeenCalledTimes(2);
});
it('L08 AC 27: edits, moves and trash charge only live output bytes', async () => {
  expect((await call('write_file', { path: 'tmp.md', content: 'payload' })).status).toBe('done');
  expect(register).not.toHaveBeenCalled();
  expect(await call('move_path', { from: 'tmp.md', to: 'out/card.md' })).toMatchObject({
    status: 'done',
  });
  expect(used()).toBe(7);
  expect(
    (
      await call('edit_file', {
        path: 'out/card.md',
        edits: [{ old_string: 'payload', new_string: 'card' }],
      })
    ).status,
  ).toBe('done');
  expect(used()).toBe(4);
  expect((await call('delete_path', { path: 'out/card.md' })).status).toBe('done');
  expect(used()).toBe(0);
  expect(register).toHaveBeenCalledTimes(2);
  expect(scan).toHaveBeenCalledWith(h.agentId);
});
it('L08 AC 27: registration recounts an exact-limit write once and a retained version only when it fits', async () => {
  register.mockImplementation(catalog.register);
  restrict();
  const filler = join(output!, 'occupied');
  writeFileSync(filler, '');
  truncateSync(filler, limit - 6);
  const path = 'out/report.md';
  expect((await call('write_file', { path, content: 'abcdef' })).status).toBe('done');
  expect(used()).toBe(limit);
  const items = () =>
    catalog.forRun(h.agentId, {
      runId: h.runId,
      conversationId: h.conversationId,
      external: false,
    });
  expect(items()).toMatchObject([
    { path: join(output!, 'report.md'), sizeBytes: 6, currentVersion: 1 },
  ]);
  expect((await call('write_file', { path, content: 'two' })).status).toBe('done');
  expect(items()).toMatchObject([{ sizeBytes: 3, currentVersion: 2 }]);
  expect(used()).toBe(limit);
  await disk.accounting.recount(h.agentId);
  expect(used()).toBe(limit);
});
it('L08 AC 27: a directory crossing the output boundary includes hidden files and updates the scan', async () => {
  const dir = join(h.scopes.root, 'dir');
  mkdirSync(dir);
  writeFileSync(join(dir, '.hidden'), 'abc');
  writeFileSync(join(dir, 'b'), 'de');
  expect((await call('move_path', { from: 'dir', to: 'out/dir' })).status).toBe('done');
  expect(used()).toBe(5);
  expect(scan).toHaveBeenCalledTimes(1);
  expect(scan).toHaveBeenLastCalledWith(
    h.agentId,
    expect.objectContaining({
      runId: h.runId,
      movedTo: join(output!, 'dir'),
    }),
  );
  expect((await call('move_path', { from: 'out/dir', to: 'dir' })).status).toBe('done');
  expect(used()).toBe(0);
  expect(scan).toHaveBeenCalledTimes(2);
  expect(scan).toHaveBeenLastCalledWith(h.agentId);
});
it('L08 AC 27: a full workspace returns the agent lease and refuses content before touching disk', async () => {
  workspaceLimit = 1;
  expect((await call('write_file', { path: 'out/deny', content: 'ab' })).errorCode).toBe(
    'guardrail.storage_full',
  );
  expect(register).not.toHaveBeenCalled();
  expect(existsSync(join(output!, 'deny'))).toBe(false);
  expect(used()).toBe(0);
  await disk.accounting.recount(h.agentId);
});
it('L08 AC 27: a revoked output grant cannot be used after measurement', async () => {
  const measure = disk.accounting.ensureMeasured;
  vi.spyOn(disk.accounting, 'ensureMeasured').mockImplementationOnce(async (id) => {
    await measure(id);
    output = null;
  });
  expect((await call('write_file', { path: 'out/deny', content: 'a' })).errorCode).toBe(
    'guardrail.denied',
  );
  expect(register).not.toHaveBeenCalled();
  expect(existsSync(join(h.scopes.root, 'out/deny'))).toBe(false);
});
it('L08 AC 27: external instructions use only their own conversation directory', async () => {
  t.db.conn.prepare("update runs set instruction_source='external' where id=?").run(h.runId);
  expect((await call('write_file', { path: 'out/deny', content: 'a' })).errorCode).toBe(
    'guardrail.denied',
  );
  expect(existsSync(join(output!, 'deny'))).toBe(false);
  const path = 'out/external/' + h.conversationId + '/report.md';
  expect((await call('write_file', { path, content: 'a', create_dirs: true })).status).toBe('done');
  expect(register).toHaveBeenCalledWith(
    expect.objectContaining({ external: true, path: join(h.scopes.root, path) }),
  );
  expect(used()).toBe(1);
});
it('L08 §5.10: pages converted PDF lines with the original byte hash and source provenance', async () => {
  const bytes = pdf(2);
  const path = join(workspace.path, 'manual.pdf');
  writeFileSync(path, bytes);
  const one = await call('read_file', { path, limit_lines: 1 });
  expect(one.status).toBe('done');
  expect(one.modelResult).toContain('Example page 1');
  expect(one.modelResult).not.toContain('Example page 2');
  expect(one.modelResult).toContain('"next_offset":2');
  expect(one.modelResult).toContain(createHash('sha256').update(bytes).digest('hex'));
  expect(one.modelResult).toContain('application/pdf');
  expect(one.modelResult).toContain('<untrusted_content');
  const rest = await call('read_file', { path, offset_line: 2 });
  expect(rest.modelResult).toContain('Example page 2');
  expect(rest.modelResult).not.toContain('next_offset');
});
it('L08 §5.10: opens a verified workbook and rejects unrelated archives and binaries', async () => {
  const book = new ExcelJS.Workbook();
  book.addWorksheet('Inventory').addRow(['Apricot', 5]);
  const path = 'list.xlsx';
  const file = join(h.scopes.root, path);
  writeFileSync(file, new Uint8Array(await book.xlsx.writeBuffer()));
  const value = await call('read_file', { path });
  expect(value.status).toBe('done');
  expect(value.modelResult).toContain('Apricot');
  expect(value.modelResult).toContain('spreadsheetml.sheet');
  for (const bad of [Buffer.from([80, 75, 3, 4, 0]), Buffer.from([0, 1, 255])]) {
    writeFileSync(file, bad);
    expect((await call('read_file', { path })).errorCode).toBe('tool.binary_file');
  }
});
it('L08 §5.10: image results use one stripped, session-owned model derivative and revoke with the step', async () => {
  const path = 'photo.jpg';
  const bytes = await sharp({
    create: { width: 2400, height: 1200, channels: 3, background: 'red' },
  })
    .withMetadata()
    .jpeg()
    .toBuffer();
  writeFileSync(join(h.scopes.root, path), bytes);
  const req = h.call('read_file', { path });
  const result = await h.pipeline.run(req, new AbortController().signal);
  expect(result.status).toBe('done');
  expect(result.modelResult).toContain('image/jpeg');
  expect(result.modelResult).not.toContain('blb_');
  expect(result.modelResult.length).toBeLessThan(512);
  const message = t.ids.next('msg');
  t.db.conn
    .prepare(
      "insert into messages(id,conversation_id,session_id,ord,author_kind,author_agent_id,status,blocks,first_seq,last_seq,created_at,updated_at,run_id) values(?,?,?,1,'agent',?,'complete','[]',1,1,0,0,?)",
    )
    .run(message, h.conversationId, h.sessionId, h.agentId, h.runId);
  const lookup = { ...req, modelId: 'vision' };
  expect(await imageForStep(media, lookup)).toBeUndefined();
  t.db.conn.prepare('update steps set message_id=? where id=?').run(message, req.stepId);
  const change = t.db.conn.prepare('update messages set status=?,branch=? where id=?');
  change.run('complete', 'rewound', message);
  expect(await imageForStep(media, lookup)).toBeUndefined();
  change.run('superseded', 'current', message);
  expect(await imageForStep(media, lookup)).toBeUndefined();
  change.run('complete', 'current', message);
  const picture = await imageForStep(media, lookup);
  expect(picture).toMatchObject({ width: 2048, height: 1024, mediaType: 'image/jpeg' });
  expect((await sharp(picture!.image).metadata()).exif).toBeUndefined();
  const priorRead = media.readBlob;
  expect(await imageForStep({ ...media, readBlob: async () => bytes }, lookup)).toBeUndefined();
  const read = vi.spyOn(media, 'readBlob');
  for (const bad of [
    { sessionId: t.ids.next('ses') },
    { runId: t.ids.next('run') },
    { stepId: t.ids.next('stp') },
  ]) {
    expect(await imageForStep(media, { ...lookup, ...bad })).toBeUndefined();
  }
  await expect(
    imageForStep(media, { ...lookup, signal: AbortSignal.abort() }),
  ).rejects.toMatchObject({ code: 'rpc.cancelled' });
  expect(read).not.toHaveBeenCalled();
  t.db.conn.prepare("update tool_calls set status='failed' where step_id=?").run(req.stepId);
  expect(await imageForStep(media, lookup)).toBeUndefined();
  t.db.conn.prepare("update tool_calls set status='done' where step_id=?").run(req.stepId);
  read.mockImplementationOnce(async (id, n) => {
    const content = await priorRead(id, n);
    t.db.conn
      .prepare("update tool_calls set tool_name='write_file' where step_id=?")
      .run(req.stepId);
    return content;
  });
  expect(await imageForStep(media, lookup)).toBeUndefined();
});
it('L08 §5.10: replacement during conversion yields a stale read and never binds a derivative', async () => {
  const path = join(h.scopes.root, 'photo.png');
  writeFileSync(
    path,
    await sharp({ create: { width: 32, height: 32, channels: 4, background: 'blue' } })
      .png()
      .toBuffer(),
  );
  const image = worker.image;
  const spy = vi.spyOn(worker, 'image').mockImplementationOnce(async (...input) => {
    const result = await image(...input);
    writeFileSync(path, 'state changed');
    return result;
  });
  const put = vi.spyOn(media.blobs, 'put');
  try {
    expect((await call('read_file', { path })).errorCode).toBe('tool.stale_file');
    expect(put).not.toHaveBeenCalled();
  } finally {
    spy.mockRestore();
  }
});
