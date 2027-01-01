import { archiveHandlers } from '../context/workspace';
import { measureAgent } from '../context/accounting';
import type { StorageStats } from '@koda/contracts/entities/storage';
import { fail, optionalKey, result, str } from '../kernel';
import { MOCK_SYSTEM_INFO } from './system';
import type { MockContext, MockHandlers } from './types';

function stats({ state, sim }: MockContext): StorageStats {
  const rows = [
    state.profile,
    state.agents,
    [...state.conversations.values()],
    [...state.settings],
    state.templates,
    [...state.memories.values()],
    [...state.memoryHistory],
    Array.from(state.knowledge.rows.values(), (row) => [
      row.item,
      row.docs,
      Array.from(row.chunks),
    ]),
    Array.from(state.skills.rows.values(), (row) => row.latest.skill),
    Array.from(state.artifacts.values(), (row) => row.item),
    [...state.secrets.values()],
    [...state.trustedFolders.values()],
    state.auditLog,
    sim.sessions.all().map(({ messages, runs }) => ({ messages, runs })),
  ];
  return {
    dataDir: MOCK_SYSTEM_INFO.dataDir,
    dbBytes: new TextEncoder().encode(JSON.stringify(rows)).byteLength,
    walBytes: 0,
    ...state.files.measure(),
    backupsBytes: state.backups.reduce((sum, row) => sum + row.bytes, 0),
    logsBytes: 0,
    cacheBytes: 0,
    browserProfilesBytes: 0,
    mcpBytes: null,
    runtimeBytes: null,
    workspaceBytes: 0,
    freeDiskBytes: null,
    diskState: 'ok',
  };
}

// Projections and search in the mock read the authoritative rows directly. There is no SQLite
// file, worker queue, or stale secondary index to maintain.
function maintenance(path: string) {
  return (input: Record<string, unknown>, ctx: MockContext) =>
    ctx.kernel.once(optionalKey(input), path, () => {
      if (path === 'storage.recount') {
        const items =
          input['agentId'] === undefined
            ? ctx.state.agents
            : [ctx.state.agent(str(input, 'agentId'))];
        for (const item of items) measureAgent(ctx, item.id, true);
      }
      const jobId = ctx.kernel.newId('job');
      if (path === 'storage.backup') {
        const { dbBytes } = stats(ctx);
        ctx.state.backups.unshift({
          id: ctx.kernel.newId('backup'),
          kind: 'manual',
          bytes: dbBytes,
          schemaHead: MOCK_SYSTEM_INFO.schemaHead,
          appVersion: MOCK_SYSTEM_INFO.coreVersion,
          createdAt: ctx.kernel.iso(),
        });
      }
      ctx.state.storageJobs.set(jobId, { status: 'done', progress: null });
      return result({ jobId }, ctx.kernel.head);
    });
}

function confirmBackup(ctx: MockContext, id: string) {
  if (!ctx.state.backups.some((backup) => backup.id === id)) fail('rpc.not_found', 'backup');
  fail('core.no_host');
}

export const storageHandlers: MockHandlers = {
  'storage.stats': (_input, ctx) => stats(ctx),
  'app.storageStats': (_input, ctx) => {
    const { dataDir, dbBytes, backupsBytes, blobsBytes, browserProfilesBytes } = stats(ctx);
    return {
      dataDir,
      totalBytes: dbBytes + backupsBytes + blobsBytes + browserProfilesBytes,
      dbBytes,
      blobBytes: blobsBytes,
      browserProfilesBytes,
    };
  },
  'storage.listBackups': (_input, ctx) => ({ items: ctx.state.backups.slice(0, 1_000) }),
  'storage.lastImportReport': (_input, ctx) => ctx.state.importReport,
  'storage.backup': maintenance('storage.backup'),
  'storage.restore': (input, ctx) => confirmBackup(ctx, str(input, 'backupId')),
  'storage.deleteBackup': (input, ctx) => confirmBackup(ctx, str(input, 'id')),
  'storage.wipe': () => fail('core.no_host'),
  ...archiveHandlers,
  'storage.checkIntegrity': maintenance('storage.checkIntegrity'),
  'storage.rebuildProjections': maintenance('storage.rebuildProjections'),
  'storage.recount': maintenance('storage.recount'),
  'storage.clearCache': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'storage.clearCache', () =>
      result({ freedBytes: 0 }, ctx.kernel.head),
    ),
  'jobs.watch': async function* (input, ctx) {
    const value = ctx.state.storageJobs.get(str(input, 'jobId'));
    if (!value) fail('rpc.not_found', 'job');
    if (ctx.signal?.aborted) return;
    yield { type: 'snapshot', value, cursor: 1 };
    if (!ctx.signal?.aborted) yield { type: 'end', reason: 'completed' };
  },
};
