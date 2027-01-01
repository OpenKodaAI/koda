import { KodaError } from '../../kernel';
import type {
  DynamicToolContext,
  DynamicToolDefinition,
  ToolCallRequest,
  DynamicToolTarget,
} from '../../tools';
import { sortClasses, canonicalJson } from '../../tools';
import type { DefinitionDeps, Operation, ToolScope } from './m5-operations';
import { operations, policyTool } from './m5-operations';
import * as z from 'zod';

function denied(): never {
  throw new KodaError('guardrail.denied');
}
const args = z.record(z.string(), z.unknown());

function facts(
  d: DefinitionDeps,
  op: Operation,
): NonNullable<DynamicToolDefinition['integration']> {
  return (args, run) => {
    const ctx = {
      agentId: run.agentId,
      sessionId: run.sessionId,
      ...(run.runId ? { runId: run.runId } : {}),
    };
    const scope = d.scope(ctx);
    if (!scope || scope.deliveringAccountId === null || !op.integrationId) return null;
    const tool = policyTool(op, scope);
    try {
      const selection = d.policy.route(tool, args, !!op.frameAction || d.tainted(run.sessionId));
      const rule = d.policy.classify(tool.id, tool.name, op.declared);
      if (!rule?.enabled) return null;
      return {
        grant: selection.grant,
        classes: selection.classes,
        borrowed: d.borrowed?.(run.runId, tool, selection.accountId) ?? false,
        ...d.reply({
          run,
          integrationId: tool.id,
          accountId: selection.accountId,
          name: tool.name,
          args: selection.args,
          recipientArgs: rule.recipientArgs,
          replyTool: rule.replyTool,
        }),
      };
    } catch (error) {
      if (error instanceof KodaError && error.code === 'guardrail.denied') return null;
      throw error;
    }
  };
}
function exposure(d: DefinitionDeps, op: Operation, scope?: ToolScope) {
  if (!op.integrationId) return op;
  const classification = d.policy.classify(op.integrationId, op.raw, op.declared);
  const exposed = scope ? d.policy.expose(policyTool(op, scope)) : null;
  if (scope && !exposed) return;
  const additions = (exposed?.classes ?? classification?.classes ?? []).filter(
    (c) => !op.defaults.includes(c),
  );
  return {
    declared: additions.length ? sortClasses([...op.declared, ...additions]) : op.declared,
    schema: exposed?.schema ?? op.schema,
  };
}

function view(
  d: DefinitionDeps,
  op: Operation,
  scope: ToolScope | undefined,
  sessionTotals: boolean,
): DynamicToolDefinition | undefined {
  const allowed = exposure(d, op, scope);
  if (!allowed) return;
  const def: DynamicToolDefinition = {
    name: op.name,
    origin: op.integrationId ? 'integration' : 'mcp',
    originRef: op.integrationId ?? op.target.serverId!,
    description: sessionTotals ? '' : d.untrusted(op.description, op.name),
    inputSchema: allowed.schema,
    hash: op.hash,
    declared: allowed.declared,
    defaults: op.defaults,
    timeoutMs: op.timeoutMs,
    tokenEstimate: op.tokenEstimate,
  };
  if (op.integrationId) def.integration = facts(d, op);
  return def;
}
export interface ResolvedOperation {
  op: Operation;
  grant?: ReturnType<DefinitionDeps['policy']['route']>['grant'];
  target: DynamicToolTarget;
  args: Record<string, unknown>;
}
export function definitionSource(d: DefinitionDeps) {
  function list(ctx?: DynamicToolContext, name?: string) {
    const scope = ctx ? d.scope(ctx) : undefined;
    if (scope === null || scope?.deliveringAccountId === null) return [];
    const seen = new Set<string>();
    const definitions: DynamicToolDefinition[] = [];
    const totals = !!ctx?.sessionTotals && !name && !ctx.appServerId;
    for (const op of operations(d, scope, name, ctx?.appServerId, totals)) {
      if (seen.has(op.name)) continue;
      const def = view(d, op, scope, totals);
      if (!def) continue;
      definitions.push(def);
      seen.add(op.name);
    }
    return definitions;
  }
  function resolve(def: DynamicToolDefinition, call: ToolCallRequest): ResolvedOperation {
    const scope = d.scope(call);
    if (!scope || scope.deliveringAccountId === null || def.name !== call.toolName) return denied();
    const parsed = args.safeParse(call.args);
    if (!parsed.success) throw new KodaError('tool.invalid_input');
    const raw = parsed.data;
    const rows = [...operations(d, scope, def.name, call.app?.target.serverId ?? undefined)].filter(
      (op) => op.hash === def.hash && (op.integrationId ?? op.target.serverId) === def.originRef,
    );
    const first = rows[0];
    if (!first) return denied();
    if (!first.integrationId) return { op: first, target: first.target, args: raw };
    const selection = d.policy.route(
      policyTool(first, scope),
      raw,
      !!call.app || d.tainted(call.sessionId),
    );
    const op = rows.find((x) => !x.target.serverId || x.target.accountId === selection.accountId);
    if (!op) return denied();
    const target = { ...op.target, accountId: selection.accountId };
    return { op, target, args: selection.args, grant: selection.grant };
  }
  function check(def: DynamicToolDefinition, target: DynamicToolTarget, call: ToolCallRequest) {
    const current = resolve(def, call);
    if (canonicalJson(current.target) !== canonicalJson(target))
      throw new KodaError('mcp.tool_changed');
    return current;
  }
  return {
    list,
    lookup: (name: string, ctx?: DynamicToolContext) => list(ctx, name)[0],
    target: (def: DynamicToolDefinition, call: ToolCallRequest) => resolve(def, call).target,
    check,
  };
}
