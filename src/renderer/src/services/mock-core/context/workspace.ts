import type { InspectImportResult } from '@koda/contracts/entities/storage';
import type { InputOf } from '../../procedures';
import { queryKey } from '../../data/keys';
import { byteCount } from './accounting';
import { prepare, publish, select, snapshot, type Package } from './agent-package';
import { fail, optionalKey, result } from '../kernel';
import { MOCK_SYSTEM_INFO } from '../handlers/system';
import type { MockContext, MockHandler } from '../handlers/types';

type Path = 'storage.export' | 'storage.inspectImport' | 'storage.import' | 'storage.importAgents';
function command<P extends Path>(
  path: P,
  run: (input: InputOf<P>, ctx: MockContext) => unknown,
): MockHandler {
  return (input, ctx) => {
    const apply = () => run(input as InputOf<P>, ctx);
    const key = optionalKey(input);
    return key
      ? ctx.kernel.writeOnce(ctx.clientId + '\0' + key, queryKey(path, input), apply)
      : apply();
  };
}
function complete(ctx: MockContext, jobId: string) {
  ctx.state.storageJobs.set(jobId, { status: 'done', progress: null });
  return result({ jobId }, ctx.kernel.head);
}
function archive(ctx: MockContext, archiveId: string) {
  const row = ctx.state.transfers.inspections.rows.get(archiveId);
  if (!row || row.client !== ctx.clientId || row.expires <= ctx.kernel.now())
    fail('path.grant_invalid');
  return row.data;
}
function manifest(ctx: MockContext, rows: Package[]): InspectImportResult {
  const { schemaHead, coreVersion, contractVersion } = MOCK_SYSTEM_INFO;
  const archiveId = ctx.kernel.newId('pkg').slice(-22);
  ctx.state.transfers.inspections.rows.set(archiveId, {
    data: rows,
    client: ctx.clientId,
    expires: ctx.kernel.now() + 1_800_000,
  });
  const agents = rows.map(({ agent, histories }) => ({
    id: agent.id,
    name: agent.name,
    sessions: histories.reduce((n, h) => n + h.sessions.length, 0),
  }));
  let bytes = 0;
  const text = JSON.stringify(rows, (_key, value: unknown) => {
    if (!(value instanceof Uint8Array)) return value;
    bytes += value.length;
    return undefined;
  });
  return {
    archiveId,
    agents,
    warnings: [],
    manifest: {
      format: 1,
      appVersion: coreVersion,
      contractVersion,
      schemaHead,
      createdAt: ctx.kernel.iso(),
      counts: { agents: agents.length },
      entryCount: rows.length,
      totalBytes: byteCount(text) + bytes,
    },
  };
}

export const archiveHandlers = {
  'storage.export': command('storage.export', ({ destination }, ctx) => {
    if (typeof destination !== 'string') fail('core.no_host');
    const file = ctx.state.files.take(destination, ctx.clientId);
    if ('files' in file) fail('storage.invalid_destination');
    const items = ctx.state.agents.map((agent) =>
      snapshot(ctx, agent.id, { memory: true, knowledgeFiles: true, conversations: true }),
    );
    ctx.state.transfers.workspace.publish(ctx.state, file.name, items);
    return complete(ctx, ctx.kernel.newId('job'));
  }),
  'storage.inspectImport': command('storage.inspectImport', (input, ctx) => {
    const rows = ctx.state.transfers.workspace.read(ctx, input.archive, 'export.invalid_archive');
    return result(manifest(ctx, rows), ctx.kernel.head);
  }),
  'storage.import': command('storage.import', ({ archiveId }, ctx) => {
    archive(ctx, archiveId);
    fail('core.no_host');
  }),
  'storage.importAgents': command(
    'storage.importAgents',
    ({ archiveId, agentIds, include }, ctx) => {
      const rows = archive(ctx, archiveId);
      const selected = new Set(agentIds);
      const items = rows.filter((r) => selected.has(r.agent.id));
      if (!items.length || items.length !== agentIds.length) fail('export.invalid_archive');
      const jobId = ctx.kernel.newId('job');
      const stages = items.map((pkg) => prepare(ctx, select(pkg, include), jobId));
      publish(ctx, stages);
      return complete(ctx, jobId);
    },
  ),
};
