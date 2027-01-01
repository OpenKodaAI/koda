import type { InputOf } from '../../procedures';
import type {
  McpServerDetails,
  McpServerView,
  McpToolView,
  McpConfig,
  McpScope,
} from '@koda/contracts/entities/mcp';
import type { McpLogItem } from '@koda/contracts/entities/connection-flows';
import { mcpServers } from '../../../mocks/integrations';
import { Journal } from './stream';
import { fail, fixtureId, result } from '../kernel';
import type { MockContext } from '../handlers/types';

export interface Server {
  view: McpServerView;
  config: McpConfig;
  tools: McpToolView[];
  logs: Journal<McpLogItem>;
  preview?: { clientId: string; until: number; toolsHash: string };
}
export function descriptors(
  name: string,
  names = ['read_document', 'write_document'],
): McpToolView[] {
  return names.map((tool) => ({
    name: tool,
    exposedName: ('mcp__' + name + '__' + tool).replace(/-/g, '_').slice(0, 64),
    description: tool,
    state: 'pending',
    enabled: false,
    risk: [tool.startsWith('write') ? 'write' : 'read'],
    inputSchema: { type: 'object' },
  }));
}
export function seedServers(demo: boolean) {
  const servers = new Map<string, Server>();
  if (!demo) return servers;
  for (const item of mcpServers) {
    const { name, transport, status, endpoint } = item;
    const env =
      transport === 'stdio' ? (item.env ?? []).map(({ key }) => ({ key, set: true })) : [];
    const tools = descriptors(name, item.tools ?? []);
    for (const tool of tools) {
      tool.state = 'approved';
      tool.enabled = true;
    }
    const scope = { kind: 'workspace' } as const;
    const config: McpConfig = {
      name,
      transport,
      scope,
      args: [],
      env,
      headers: [],
      secretArgs: [],
      secretUrl: false,
      sandbox: transport === 'stdio',
      ...(transport === 'stdio'
        ? {
            launch: { kind: 'binary', command: endpoint.split(' ')[0] ?? name },
            args: endpoint.split(' ').slice(1),
          }
        : { url: endpoint }),
    };
    const id = fixtureId('mcp', item.id);
    const view: McpServerView = {
      id,
      name,
      transport,
      scope,
      status,
      endpoint,
      enabled: true,
      toolCount: tools.length,
      tools: tools.map((t) => t.name),
      env,
      origin: 'user',
      sandboxed: transport === 'stdio',
      configHash: servers.size.toString(16).padStart(64, '0'),
    };
    if (item.error) {
      view.error = { key: 'mcp.auth_required' };
      view.attention = 'auth';
      config.authKind = 'oauth';
    }
    servers.set(id, { config, view, tools, logs: new Journal() });
  }
  return servers;
}
export function details(row: Server): McpServerDetails {
  return { ...row.view, config: row.config };
}
export function sameScope(a: McpScope, b: InputOf<'mcp.testDraft'>['draft']['scope']) {
  return a.kind === b.kind && (a.kind === 'workspace' || (b.kind !== 'workspace' && a.id === b.id));
}
export function checkName(ctx: MockContext, config: McpConfig, id?: string) {
  if (config.scope.kind === 'agent') ctx.state.agent(config.scope.id);
  for (const { view } of ctx.state.connections.servers.values()) {
    if (view.id !== id && view.name === config.name && sameScope(view.scope, config.scope))
      fail('mcp.name_taken');
  }
}
export function requireConsent(row: Server) {
  if (row.view.attention === 'consent') fail('mcp.consent_required');
}
export function ready(row: Server) {
  requireConsent(row);
  if (row.view.attention === 'auth') fail('mcp.auth_required');
  if (row.view.attention === 'runtime-missing') fail('mcp.runtime_missing');
  if (!row.view.enabled) fail('mcp.not_running');
}
export function stop(row: Server) {
  row.view.status = 'stopped';
  delete row.preview;
}
export function change(ctx: MockContext, row: Server) {
  const { view, logs } = row;
  ctx.sim.runs.documents.expire((read) => read.serverId === view.id);
  view.tools = row.tools.filter((t) => t.state === 'approved' && t.enabled).map((t) => t.name);
  view.toolCount = view.tools.length;
  logs.append({
    seq: logs.head + 1,
    at: ctx.kernel.iso(),
    level: 'info',
    source: 'koda',
    text: view.status,
  });
  return result(view, ctx.kernel.change('mcp', view.id));
}
