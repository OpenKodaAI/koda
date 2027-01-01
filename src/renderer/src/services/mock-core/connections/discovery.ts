import type { Id } from '@koda/contracts/ids';
import type { McpImportCandidate, McpRegistryEntry } from '@koda/contracts/entities/mcp';
import type { McpRuntimeEvent } from '@koda/contracts/entities/connection-flows';
import { fail, result } from '../kernel';
import { Journal } from './stream';
import { type Handlers, ok, page } from './shared';
import { add } from './servers';
import { change, stop } from './server';

const imported = {
  name: 'imported-docs',
  scope: { kind: 'workspace' },
  transport: 'http',
  url: 'https://import.invalid/mcp',
} as const;
const registry: McpRegistryEntry[] = [
  {
    name: 'workspace-documents',
    description: 'Read workspace documents',
    version: '1.0.0',
    packages: [
      {
        registryType: 'npm',
        identifier: 'workspace-documents',
        version: '1.0.0',
        transport: 'stdio',
      },
    ],
    remotes: [],
  },
  {
    name: 'project-search',
    description: 'Search the project',
    version: '1.0.0',
    packages: [],
    remotes: [{ url: 'https://search.invalid/mcp', type: 'streamable-http' }],
  },
];
export const discoveryHandlers = {
  'mcp.searchRegistry': ({ query, cursor }, ctx) => {
    const rows = registry.filter((row) =>
      (row.name + ' ' + row.description).includes(query.toLowerCase().trim()),
    );
    return { ...page(rows, cursor, 30), ageMs: ctx.kernel.now() - ctx.kernel.startedAt };
  },
  'mcp.scanImports': (_, ctx) => {
    const id = ctx.kernel.newId('candidate');
    ctx.state.connections.imports.set(ctx.clientId, id);
    const candidate: McpImportCandidate = {
      id,
      source: 'cursor-user',
      scope: { kind: 'workspace' },
      name: imported.name,
      endpoint: imported.url,
      args: [],
      envKeys: [],
      flags: [],
    };
    if ([...ctx.state.connections.servers.values()].some((row) => row.view.name === candidate.name))
      candidate.flags.push('duplicate');
    return [candidate];
  },
  'mcp.applyImport': async ({ candidates }, ctx) => {
    const include = candidates.filter((c) => c.include);
    const staged = ctx.state.connections.imports.get(ctx.clientId);
    ctx.state.connections.imports.delete(ctx.clientId);
    if (!include.length) return result([], ctx.kernel.head);
    const [item] = include;
    if (
      !item ||
      include.length !== 1 ||
      staged !== item.id ||
      item.secretArgs?.length ||
      item.pinVersion
    )
      fail('mcp.import_parse_failed');
    const receipt = await add(ctx, imported, 'import');
    return result([receipt.value], receipt.changeSeq);
  },
  'mcp.listRuntimes': (_, ctx) => ctx.state.connections.runtimes,
  'mcp.installRuntime': ({ kind }, ctx) => {
    const { connections } = ctx.state;
    const runtime =
      connections.runtimes.find((r) => r.kind === kind) ?? fail('mcp.runtime_missing');
    const jobId = ctx.kernel.newId('job');
    const events = new Journal<McpRuntimeEvent>();
    events.append(
      { step: 'download', pct: 0, done: false },
      { step: 'verify', pct: 50, done: false },
      { step: 'unpack', pct: 80, done: false },
      { step: 'check', pct: 100, done: true },
    );
    events.finish();
    connections.jobs.set(jobId, events);
    if (connections.jobs.size > 100)
      connections.jobs.delete(connections.jobs.keys().next().value ?? '');
    runtime.source = 'managed';
    runtime.version = runtime.pinned;
    for (const row of connections.servers.values()) {
      if (
        row.view.attention === 'runtime-missing' &&
        row.config.launch?.kind === (kind === 'node' ? 'npm' : 'pypi')
      ) {
        delete row.view.attention;
        change(ctx, row);
      }
    }
    return result({ jobId }, ctx.kernel.change('mcp', null));
  },
  'mcp.removeRuntime': ({ kind }, ctx) => {
    const { connections } = ctx.state;
    const runtime =
      connections.runtimes.find((r) => r.kind === kind) ?? fail('mcp.runtime_missing');
    const stoppedServers: Id<'mcp'>[] = [];
    if (runtime.source === 'managed') {
      runtime.source = kind === 'node' ? 'system' : 'none';
      if (kind === 'uv') delete runtime.version;
      for (const row of connections.servers.values()) {
        if (row.config.launch?.kind !== (kind === 'node' ? 'npm' : 'pypi')) continue;
        if (row.view.status === 'running') stoppedServers.push(row.view.id);
        stop(row);
        if (kind === 'uv' && row.view.attention !== 'consent')
          row.view.attention = 'runtime-missing';
        change(ctx, row);
      }
    }
    return result({ ...ok, stoppedServers }, ctx.kernel.change('mcp', null));
  },
  'mcp.runtimeJob': ({ jobId, streamId }, ctx) => {
    const events = ctx.state.connections.jobs.get(jobId) ?? fail('mcp.not_found');
    return events.read(ctx, streamId);
  },
} satisfies Handlers;
