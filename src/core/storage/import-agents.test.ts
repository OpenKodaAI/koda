import { createHash } from 'node:crypto';
import { copyFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buffer } from 'node:stream/consumers';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { fakeHostBridge } from '../api/testing';
import { createKernelMeta, createEventStore } from '../db';
import { MIGRATIONS, migratedTestDb, seedToolRun, type MigratedTestDb } from '../db/testing';
import { seededRandom } from '../kernel';
import { tempDir } from '../kernel/testing';
import { createStorage, type Storage } from './create';
import { ARCHIVE_TTL_MS } from './imports';
import type { AgentArchiveSource } from './import-agents';

let t: MigratedTestDb,
  out: ReturnType<typeof tempDir>,
  app: Storage,
  agentId: ReturnType<typeof seedToolRun>['agentId'];
const clientId = 'picker';
const include = { memory: false, conversations: true, knowledgeFiles: false };
const token = (value: string) =>
  createHash('sha256').update(value).digest('base64url').slice(0, 22);

beforeEach(() => {
  t = migratedTestDb();
  out = tempDir();
  agentId = seedToolRun(t).agentId;
  const meta = createKernelMeta(t);
  t.db.write((tx) => meta.set(tx, 'instance.id', t.ids.ulid()));
  app = createStorage({
    ...t,
    meta,
    events: createEventStore(t),
    migrations: MIGRATIONS,
    random: seededRandom(1),
    randomToken: () => token(t.ids.ulid()),
    dataDir: t.dir,
    appVersion: 'test',
    osTmpDir: out.path,
    paths: { redeem: (value) => ({ path: join(out.path, token(value) + '.zip'), kind: 'file' }) },
    bridge: fakeHostBridge({ 'os.confirm': () => ({ confirmed: true }) }),
    restart: { request() {} },
    freeDiskBytes: () => undefined,
    settings: {
      workspaceFolder: async () => out.path,
      backupAuto: () => false,
      backupKeep: () => 1,
    },
  });
});
afterEach(async () => {
  app.stop();
  await app.runner.stop();
  t.close();
  out.cleanup();
});

async function archive(dest = 'archive') {
  const { jobId } = await app.service.exportData({
    destination: dest,
    clientId,
    includeWorkspaceFiles: false,
  });
  await app.runner.drain();
  expect(app.jobs.get(jobId)?.status).toBe('done');
  return {
    archiveId: (await app.service.inspectImport({ archive: dest, clientId })).archiveId,
    include,
    agentIds: [agentId],
  };
}

it('stages only the client selection from a read-only detached copy and keeps paths and grants out of the job', async () => {
  const { agentId: other } = seedToolRun(t);
  const bytes = Buffer.from('selected blob');
  const digest = await app.blobs.put(bytes, { kind: 'attachment', id: 'archive-test' });
  const input = await archive();
  let visited: Record<string, unknown> | undefined;
  const start = app.installAgentImport({
    async stageArchive(source) {
      const db = source.conn;
      expect(() => db.prepare('delete from agents').run()).toThrow();
      expect(db.prepare('select count(*) from agents').pluck().get()).toBe(2);
      expect(() => source.blob('blb_' + '0'.repeat(64))).toThrow();
      expect(await buffer(source.blob(digest.id).open())).toEqual(bytes);
      visited = {
        ids: source.agentIds,
        jobId: source.jobId,
        caller: source.clientId,
        flags: source.include,
      };
      source.progress(1);
    },
  });
  expect(() => start(input, 'someone-else')).toThrow(
    expect.objectContaining({ code: 'path.grant_invalid' }),
  );
  expect(() => start({ ...input, agentIds: [agentId, agentId] }, clientId)).toThrow();
  expect(() => start({ ...input, agentIds: [t.ids.next('agt')] }, clientId)).toThrow();
  const { jobId } = start(input, clientId);
  input.agentIds.push(other);
  await app.runner.drain();
  expect(visited).toEqual({ ids: [agentId], jobId, caller: clientId, flags: include });
  expect(app.jobs.get(jobId)).toMatchObject({ status: 'done', payload: {}, maxAttempts: 1 });
  expect(
    readdirSync(join(t.dir, 'tmp')).filter((item) => item.startsWith('agent-source-')),
  ).toEqual([]);
  expect(t.db.conn.prepare('select count(*) from agents').pluck().get()).toBe(2);
});

it.each(['replace', 'truncate', 'expire'])(
  'rejects stale inspected sources before creating any review (%s)',
  async (reason) => {
    const first = await archive();
    let visited = 0;
    const start = app.installAgentImport({
      async stageArchive(_source: AgentArchiveSource) {
        visited++;
      },
    });
    const { jobId } = start(first, clientId);
    const file = join(out.path, token('archive') + '.zip');
    if (reason === 'replace') {
      // A second, valid export can still be the wrong archive for the selection.
      t.db.conn.prepare("update agents set role='Changed'").run();
      const { jobId: exportId } = await app.service.exportData({
        destination: 'other',
        clientId,
        includeWorkspaceFiles: false,
      });
      // Stop before the enqueued import and let the second export complete first.
      app.jobs.cancel(jobId);
      await app.runner.drain();
      expect(app.jobs.get(exportId)?.status).toBe('done');
      copyFileSync(join(out.path, token('other') + '.zip'), file);
    } else if (reason === 'truncate') writeFileSync(file, 'not an archive');
    else t.clock.advance(ARCHIVE_TTL_MS + 1);
    const id = reason === 'replace' ? start(first, clientId).jobId : jobId;
    await app.runner.drain();
    expect(visited).toBe(0);
    expect(app.jobs.get(id)).toMatchObject({
      lastError: { code: reason === 'expire' ? 'path.grant_invalid' : 'export.invalid_archive' },
    });
    expect(
      readdirSync(join(t.dir, 'tmp')).filter((item) => item.startsWith('agent-source-')),
    ).toEqual([]);
  },
);
