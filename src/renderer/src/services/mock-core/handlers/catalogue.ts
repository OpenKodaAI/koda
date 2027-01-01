import type { ToolClass, ToolDefinitionDetail } from '@koda/contracts/entities/tool';
import type { InputOf } from '../../procedures';
import { catalogue } from '../catalogue';
import { fail, optionalKey, result, str } from '../kernel';
import { outputPage } from '../tool-calls';
import { paginate } from './lists';
import type { MockContext, MockHandlers } from './types';

const ORDER: ToolClass[] = [
  'read',
  'write',
  'execute',
  'network',
  'send',
  'spend',
  'delete',
  'publish',
  'computer',
];

function summary({ inputSchema: _inputSchema, ...view }: ToolDefinitionDetail) {
  return view;
}

/** An approved tool of an MCP server is a definition too (L08 §5.2). */
function definition(ctx: MockContext, name: string): ToolDefinitionDetail {
  const { tools, connections } = ctx.state;
  if (tools.definitions.has(name)) return tools.definition(name);
  for (const { view, config, tools: listed } of connections.servers.values()) {
    const tool = listed.find((one) => one.exposedName === name && one.state === 'approved');
    if (!tool) continue;
    const byItself = config.transport === 'http' ? 'network' : 'execute';
    const classes = ORDER.filter((cls) => cls === byItself || tool.risk.includes(cls));
    return {
      ...{ name, titleKey: 'tool.label.used', description: tool.description, origin: 'mcp' },
      ...{ originRef: view.id, group: 'mcp', classes, effectiveClasses: classes },
      ...{ dynamicClasses: false, taints: true, deferred: true, enabled: tool.enabled },
      ...{ tokenEstimate: 0, inputSchema: tool.inputSchema ?? {} },
    };
  }
  return fail('tool.not_found', name);
}

/** The classes that no person can take away: those of Koda, or those the server says itself. */
function fixed(ctx: MockContext, row: ToolDefinitionDetail): ToolClass[] {
  if (row.origin !== 'mcp') return row.classes;
  for (const { tools } of ctx.state.connections.servers.values()) {
    const tool = tools.find((one) => one.exposedName === row.name);
    if (tool) return tool.risk;
  }
  return row.classes;
}

function override(input: InputOf<'tools.setOverride'>, ctx: MockContext) {
  const { tools, vault } = ctx.state;
  const current = definition(ctx, input.name);
  const kept = fixed(ctx, current);
  const enabled = input.enabled ?? current.enabled;
  const requested =
    input.classes === undefined ? current.effectiveClasses : (input.classes ?? current.classes);
  if (current.origin === 'native' && kept.some((cls) => !requested.includes(cls)))
    fail('tool.override_narrows_native');
  const effectiveClasses = ORDER.filter((cls) => requested.includes(cls) || kept.includes(cls));
  const widens =
    (enabled && !current.enabled) ||
    current.effectiveClasses.some((cls) => !effectiveClasses.includes(cls));
  if (widens && vault.state !== 'unlocked') fail('vault.locked');
  const deferred =
    input.deferred === null
      ? (catalogue.find((row) => row.name === input.name)?.deferred ?? false)
      : (input.deferred ?? current.deferred);
  const row = { ...current, enabled, deferred, effectiveClasses };
  tools.definitions.set(row.name, row);
  ctx.state.audit('tool.definition_changed', 'tool', row.name, { change: 'override' });
  return result(summary(row), ctx.kernel.change('tools', row.name));
}

export const catalogueHandlers: MockHandlers = {
  'tools.list': (input, ctx) => {
    const query = typeof input.query === 'string' ? input.query.toLowerCase() : '';
    const rows = [...ctx.state.tools.definitions.values()]
      .filter((row) => !input.origin || row.origin === input.origin)
      .filter((row) => row.name.includes(query) || row.description.toLowerCase().includes(query))
      .map(summary);
    return paginate(rows, input, 50, 100);
  },
  'tools.get': (input, ctx) => definition(ctx, str(input, 'name')),
  'tools.forSession': (input, ctx) => {
    if (!ctx.sim.sessions.all().some((log) => log.sessionId === input.sessionId))
      fail('session.not_found');
    const deferred = [...ctx.state.tools.definitions.values()].filter(
      (row) => row.enabled && row.deferred,
    );
    const tokens = deferred.reduce((sum, row) => sum + row.tokenEstimate, 0);
    return {
      loaded: [],
      deferred: deferred.length ? [{ id: 'tools', count: deferred.length, tokens }] : [],
    };
  },
  'tools.setOverride': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'tools.setOverride', () =>
      override(input as InputOf<'tools.setOverride'>, ctx),
    ),
  'toolCalls.get': (input, ctx) => ctx.state.tools.call(str(input, 'stepId')),
  'toolCalls.output': (input, ctx) =>
    outputPage(
      ctx.state.tools.output(str(input, 'stepId')),
      Number(input.offset ?? 0),
      Number(input.limit ?? 65_536),
    ),
  'shellJobs.list': (input, ctx) => {
    const jobs = [...ctx.state.tools.jobs.values()]
      .reverse()
      .map(({ view }) => view)
      .filter((job) => job.sessionId === input.sessionId);
    return paginate(jobs, input, 100, 100);
  },
  'shellJobs.kill': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'shellJobs.kill', () => {
      ctx.state.tools.kill(str(input, 'jobId'));
      return result({ ok: true }, ctx.kernel.head);
    }),
  'shellJobs.output': (input, ctx) =>
    ctx.state.tools.watch(str(input, 'jobId'), Number(input.after ?? 0), ctx.signal),
};
