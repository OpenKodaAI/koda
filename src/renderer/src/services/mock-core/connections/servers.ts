import { missingMcpValues } from '@koda/contracts/mcp-settings';
import { KodaError } from '@koda/contracts/errors';
import type { InputOf } from '../../procedures';
import type { McpServerView } from '@koda/contracts/entities/mcp';
import type { MockContext } from '../handlers/types';
import { fail, result } from '../kernel';
import { prepare } from './config';
import { Journal } from './stream';
import { ok, page, type Handlers } from './shared';
import {
  type Server,
  descriptors,
  details,
  change,
  checkName,
  sameScope,
  stop,
  ready,
} from './server';

export async function add(
  ctx: MockContext,
  draft: InputOf<'mcp.testDraft'>['draft'],
  origin: McpServerView['origin'],
) {
  const { config, configHash, consentSummary, claim } = await prepare(ctx, draft);
  if (ctx.state.connections.servers.size >= 100) fail('mcp.invalid_config');
  checkName(ctx, config);
  claim();
  const id = ctx.kernel.newId('mcp');
  const { name, transport, scope, env } = config;
  const view: McpServerView = {
    id,
    name,
    transport,
    scope,
    env,
    configHash,
    consentSummary,
    origin,
    enabled: false,
    status: 'stopped',
    toolCount: 0,
    tools: [],
    attention: 'consent',
    endpoint: consentSummary.endpoint,
    sandboxed: consentSummary.sandboxed,
  };
  const row: Server = { view, config, logs: new Journal(), tools: [] };
  ctx.state.connections.servers.set(id, row);
  return change(ctx, row);
}

function start(ctx: MockContext, id: string) {
  const row = ctx.state.connections.server(id);
  ready(row);
  row.view.status = 'running';
  delete row.preview;
  return change(ctx, row);
}
export const serverHandlers = {
  'mcp.listServers': ({ scope, cursor, limit }, ctx) => {
    const views = Array.from(ctx.state.connections.servers.values(), (s) => s.view);
    return page(
      views.filter((v) => !scope || sameScope(v.scope, scope)),
      cursor,
      limit,
    );
  },
  'mcp.getServer': ({ id }, ctx) => details(ctx.state.connections.server(id)),
  'mcp.createServer': ({ idempotencyKey: _, ...draft }, ctx) =>
    add(ctx, draft, draft.registryRef ? 'registry' : 'user'),
  'mcp.updateServer': async ({ id, patch, expectedConfigHash }, ctx) => {
    const { connections } = ctx.state;
    const row = connections.server(id),
      before = row.config;
    if (expectedConfigHash !== undefined && expectedConfigHash !== row.view.configHash)
      fail('mcp.hash_stale');
    const { config, configHash, consentSummary, claim } = await prepare(ctx, patch, id, before);
    if (connections.server(id).config !== before) fail('mcp.hash_stale');
    checkName(ctx, config, id);
    claim();
    const { view } = row;
    if (configHash !== view.configHash) {
      stop(row);
      connections.cancelAuth(id);
      view.enabled = false;
      view.attention = 'consent';
      row.tools = [];
      delete view.error;
    }
    const { name, transport, scope, env } = config;
    row.config = config;
    Object.assign(view, {
      name,
      transport,
      scope,
      env,
      configHash,
      consentSummary,
      endpoint: consentSummary.endpoint,
      sandboxed: consentSummary.sandboxed,
    });
    return change(ctx, row);
  },
  'mcp.removeServer': ({ id }, ctx) => {
    const { connections } = ctx.state;
    const row = connections.server(id);
    connections.cancelAuth(id);
    row.logs.finish('entity-deleted');
    connections.servers.delete(id);
    ctx.sim.runs.documents.expire((read) => read.serverId === id);
    return result(ok, ctx.kernel.change('mcp', id, 'delete'));
  },
  'mcp.consent': ({ id, configHash }, ctx) => {
    const { view, config } = ctx.state.connections.server(id);
    if (configHash !== view.configHash) fail('mcp.hash_stale');
    if (missingMcpValues(config)) fail('secret.not_found');
    if (view.attention === 'consent') {
      delete view.attention;
      if (config.authKind === 'oauth') view.attention = 'auth';
      if (
        config.launch?.kind === 'pypi' &&
        !config.hostId &&
        ctx.state.connections.runtimes.some((r) => r.kind === 'uv' && r.source === 'none')
      )
        view.attention = 'runtime-missing';
    }
    return change(ctx, ctx.state.connections.server(id));
  },
  'mcp.start': ({ id }, ctx) => start(ctx, id),
  'mcp.restart': ({ id }, ctx) => start(ctx, id),
  'mcp.stop': ({ id }, ctx) => {
    const row = ctx.state.connections.server(id);
    stop(row);
    return change(ctx, row);
  },
  'mcp.logs': ({ serverId, after, streamId }, ctx) =>
    ctx.state.connections.server(serverId).logs.read(ctx, streamId, after),
  'mcp.testDraft': async ({ draft, confirmedHash }, ctx) => {
    try {
      const { config, configHash, consentSummary } = await prepare(ctx, draft);
      if (!confirmedHash && draft.transport === 'stdio')
        return result({ needsConsent: true as const, configHash, consentSummary }, ctx.kernel.head);
      if (confirmedHash && confirmedHash !== configHash) fail('mcp.hash_stale');
      if (config.authKind === 'oauth') fail('mcp.auth_required');
      if (missingMcpValues(config)) fail('secret.not_found');
      const tools = descriptors(config.name).map(({ name, description }) => ({
        name,
        description,
      }));
      return result(
        { ok: true as const, tools, latencyMs: 0, protocolVersion: '2026-07-28' },
        ctx.kernel.head,
      );
    } catch (error) {
      if (!(error instanceof KodaError)) throw error;
      return result({ ok: false as const, error: error.toJSON(), logTail: [] }, ctx.kernel.head);
    }
  },
} satisfies Handlers;
