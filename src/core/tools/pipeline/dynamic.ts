import { sortClasses } from '../registry/effective';
import { dynamicContext } from '../registry/availability';
import { toolDescription } from '../registry/dynamic';
import * as z from 'zod';
import { MessageBlockSchema } from '@koda/contracts/entities/message-blocks';
import type { DynamicToolSource, DynamicToolTarget, ToolCallRequest } from '../ports';
import { asKodaError, KodaError } from '../../kernel';
import { DEFAULT_MAX_RESULT_TOKENS, defineTool } from '../registry/spec';
import { sha256 } from '../registry/definition';
import type { Registry } from '../registry/registry';
import { canonicalJson } from './calls';
import type { PreparedCall, RejectedCall } from './prepare';
import { unknownSetOf } from './unknown';

type Live = NonNullable<ReturnType<Registry['dynamic']>>;
type Deps = { registry: Registry; dynamic?: DynamicToolSource };
const jsonObject = z.record(z.string(), z.json());

function fingerprint(def: Live, target: DynamicToolTarget) {
  return sha256(
    canonicalJson([def.origin, def.originRef, def.name, def.hash, def.effectiveClasses, target]),
  );
}
function validate(schema: Record<string, unknown>, args: Record<string, unknown>) {
  try {
    return z.fromJSONSchema(schema).safeParse(args).success;
  } catch {
    return false;
  }
}

/** Only a card that this call made, for the account and the integration that it used. */
function safeBlocks(
  value: unknown,
  call: ToolCallRequest,
  target: DynamicToolTarget,
  integrationId: string | null,
) {
  const parsed = z.array(MessageBlockSchema).max(4).safeParse(value);
  if (!parsed.success) return [];
  return parsed.data.filter((b) => {
    if (b.type === 'text') return b.markdown === 'mcp.app_available_off';
    if (b.type === 'service')
      return (
        b.toolCallId === call.stepId &&
        b.integrationId === integrationId &&
        (b.accountId ?? null) === target.accountId
      );
    return b.type === 'mcp-app' && b.toolCallId === call.stepId && b.serverId === target.serverId;
  });
}

function executable(
  source: DynamicToolSource,
  registry: Registry,
  call: ToolCallRequest,
  def: Live,
  binding: string | null,
) {
  const timeout = def.timeoutMs;
  return defineTool({
    name: def.name,
    origin: def.origin,
    group: def.origin,
    description: toolDescription(def.description),
    input: jsonObject,
    classes: def.effectiveClasses,
    taints: true,
    deferred: true,
    concurrency: 'serial',
    timeout: { defaultMs: timeout, maxMs: timeout },
    maxResultTokens: DEFAULT_MAX_RESULT_TOKENS,
    view: { kind: 'tool', labelKey: 'tool.label.used', activityKey: 'tool.activity.using' },
    available: () => !!registry.dynamic(call.toolName, dynamicContext(call)),
    async execute(_input, ctx) {
      ctx.signal.throwIfAborted();
      if (binding === null) throw new KodaError('guardrail.denied');
      const current = registry.dynamic(call.toolName, dynamicContext(call));
      if (!current) throw new KodaError('tool.unavailable');
      const target = source.target(current, call);
      if (binding !== fingerprint(current, target)) throw new KodaError('mcp.tool_changed');
      call.app?.check();
      const result = await source.execute(current, target, call, ctx.signal);
      return {
        output: result.text,
        isError: result.isError === true,
        blocks: safeBlocks(
          result.blocks,
          call,
          target,
          current.origin === 'integration' ? current.originRef : null,
        ),
      };
    },
  });
}

export async function prepareDynamic(
  deps: Deps,
  request: ToolCallRequest,
  def: Live,
  cols: { argsJson: string; argsDigest: string },
  secretPaths: readonly string[],
): Promise<PreparedCall | RejectedCall> {
  const reject = (errorCode: RejectedCall['errorCode']): RejectedCall => ({
    kind: 'rejected',
    errorCode,
    ...cols,
    modelText: 'Error ' + errorCode,
  });
  const source = deps.dynamic;
  if (!source) return reject('tool.unavailable');
  const parsed = jsonObject.safeParse(request.args);
  if (!parsed.success) return reject('tool.invalid_input');
  if (secretPaths.length) return reject('tool.secret_ref_not_accepted');
  const call = { ...request, args: parsed.data };
  let target: DynamicToolTarget | null = null;
  try {
    target = source.target(def, call);
    if (call.app && canonicalJson(target) !== canonicalJson(call.app.target))
      return reject('tool.unavailable');
  } catch (err) {
    const code = asKodaError(err).code;
    // Preserve a routing denial for the guardrail audit. It never gets an executable binding.
    if (code !== 'guardrail.denied') return reject('tool.unavailable');
  }
  if (target && !validate(def.inputSchema, parsed.data)) return reject('tool.invalid_input');
  const binding = target ? fingerprint(def, target) : null;
  let classes = def.effectiveClasses;
  if (target && source.classify) {
    try {
      classes = sortClasses([...classes, ...(await source.classify(def, target, call))]);
    } catch (error) {
      return reject(asKodaError(error).code);
    }
  }
  return {
    ...cols,
    kind: 'ok',
    spec: executable(source, deps.registry, call, def, binding),
    input: parsed.data,
    classes,
    unknownSet: unknownSetOf(classes, { processSet: false, homeCall: def.homeCall === true }),
    canonicalArgs: parsed.data,
    // Integration fields such as a message's "to" identify remote recipients, not file targets.
    facts: def.origin === 'integration' ? { paths: [] } : {},
    viewKind: 'tool',
    timeoutMs: def.timeoutMs,
    target: def.name,
    dynamic: { binding, accountId: target?.accountId ?? null },
  };
}
