import { asKodaError, type KodaErrorCode } from '../../kernel';
import { connectedCall } from '../web/connected-call';
import { availability } from '../registry/availability';
import { createHash } from 'node:crypto';
import type { ToolClass, UnknownSet } from '@koda/contracts/entities/tool';
import type { SecretRedactor } from '../../secrets';
import { prepareDynamic } from './dynamic';
import type { DynamicToolSource, ToolCallRequest, ToolGuardrails } from '../ports';
import type { Registry } from '../registry/registry';
import type { AnyToolSpec, NativeOperation, ToolCtx, ViewKind } from '../registry/spec';
import type { Db, WriteTx } from '../../db';
import type { Decision, DecisionFacts, DecisionInput } from '../../guardrails';
import { canonicalJson } from './calls';
import { decisionFactsFor } from './decision-facts';
import { unknownSetOf } from './unknown';

/**
 * Steps 1–3 of L08 §5.3: resolve the name, validate the input with Zod, compute the effective
 * classes, the unknown set, canonical args and `args_digest`. Nothing here executes anything.
 */

export const MAX_ARGS_JSON = 65_536;

export interface PreparedCall {
  kind: 'ok';
  operation?: NativeOperation;
  dynamic?: { binding: string | null; accountId: string | null };
  spec: AnyToolSpec;
  proposing?: true;
  onFinish?: (tx: WriteTx) => void;
  input: unknown;
  classes: ToolClass[];
  unknownSet: UnknownSet | null;
  argsJson: string;
  argsDigest: string;
  canonicalArgs: Record<string, unknown>;
  /** What `decide` needs beyond the args, from the spec and the resolved input (L09 §5.1). */
  facts: DecisionFacts;
  target: string | null;
  viewKind: ViewKind;
  timeoutMs: number;
}

/** What the grants and the taint say now is no part of what the call is. */
function boundFacts(facts: NativeOperation['facts']) {
  const { computer: _live, ...rest } = facts;
  return rest;
}

function bindFacts(operation: NativeOperation, classes: ToolClass[]): NativeOperation {
  const binding = sha256(
    canonicalJson([
      operation.binding,
      classes,
      boundFacts(operation.facts),
      operation.target,
      operation.accountId ?? null,
      operation.processSet ?? false,
      operation.remoteEffect ?? false,
    ]),
  );
  return { ...operation, binding };
}

export function replayBinding(call: PreparedCall) {
  return call.operation?.binding ?? call.dynamic?.binding;
}

export function bindingError(call: PreparedCall, expected: string | undefined) {
  if (expected !== replayBinding(call))
    return call.operation ? 'code.hash_stale' : 'mcp.tool_changed';
}

export function decisionInput(call: ToolCallRequest, prepared: PreparedCall): DecisionInput {
  return {
    ...(call.app ? { mcpApp: true as const } : {}),
    ...(call.app?.target.serverId ? { appServerId: call.app.target.serverId } : {}),
    runId: call.runId,
    stepId: call.stepId,
    agentId: call.agentId,
    sessionId: call.sessionId,
    toolName: prepared.spec.name,
    classes: prepared.classes,
    argsDigest: prepared.argsDigest,
    args: prepared.canonicalArgs,
    facts: prepared.facts,
  };
}

export function proposalCall(call: PreparedCall, decision: Decision): PreparedCall {
  if (decision.decision !== 'ask') return call;
  const { propose, origin, persistence } = call.spec;
  if (origin !== 'native' || !propose || (persistence !== 'memory' && persistence !== 'skill'))
    return call;
  // Keep the review path specific to this attempt. The registry is shared across sessions.
  const execute = (input: unknown, ctx: ToolCtx) => propose(input, ctx, [...decision.reasonCodes]);
  return { ...call, proposing: true, spec: { ...call.spec, execute } };
}

export interface RejectedCall {
  kind: 'rejected';
  errorCode: KodaErrorCode;
  modelText: string;
  argsJson: string;
  argsDigest: string;
}

function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    let prev = row[0] ?? 0;
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const tmp = row[j] ?? 0;
      row[j] = Math.min(
        (row[j] ?? 0) + 1,
        (row[j - 1] ?? 0) + 1,
        prev + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      prev = tmp;
    }
  }
  return row[b.length] ?? 0;
}

export function closestNames(name: string, candidates: readonly string[], max = 5): string[] {
  return [...candidates]
    .sort((x, y) => distance(name, x) - distance(name, y) || (x < y ? -1 : 1))
    .slice(0, max);
}

/** JSON paths (`a.b[0]`) of string values that are `secret://` refs. */
export function secretRefPaths(value: unknown, path = ''): string[] {
  if (typeof value === 'string') return value.startsWith('secret://') ? [path] : [];
  if (Array.isArray(value)) return value.flatMap((v, i) => secretRefPaths(v, `${path}[${i}]`));
  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([k, v]) => secretRefPaths(v, path ? `${path}.${k}` : k));
  }
  return [];
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

export function argsColumns(redactor: SecretRedactor, args: unknown) {
  const canonical = canonicalJson(args);
  const redacted = canonicalJson(redactor.redactValue(args));
  const argsJson =
    redacted.length <= MAX_ARGS_JSON ? redacted : JSON.stringify({ truncated: true });
  return { argsJson, argsDigest: sha256(canonical) };
}

function unavailable(
  registry: Registry,
  call: ToolCallRequest,
  ctx: ReturnType<typeof availability>,
  known: boolean,
  cols: ReturnType<typeof argsColumns>,
): RejectedCall {
  const names = registry.discover(ctx).map((tool) => tool.name);
  const near = closestNames(call.toolName, names);
  return {
    kind: 'rejected',
    errorCode: known ? 'tool.unavailable' : 'tool.not_found',
    modelText: `Error ${known ? 'tool.unavailable' : 'tool.not_found'}: no tool named "${call.toolName}" is available. Closest: ${near.join(', ') || 'none'}.`,
    ...cols,
  };
}

export async function prepareCall(
  deps: {
    db: Db;
    registry: Registry;
    redactor: SecretRedactor;
    guardrails: ToolGuardrails;
    dynamic?: DynamicToolSource;
  },
  call: ToolCallRequest,
  ctx: ToolCtx,
): Promise<PreparedCall | RejectedCall> {
  const cols = argsColumns(deps.redactor, call.args);
  const spec = deps.registry.spec(call.toolName);
  const visibility = availability(deps.db, call);
  if (!spec) {
    const live = deps.registry.dynamic(call.toolName, visibility);
    if (live) return prepareDynamic(deps, call, live, cols, secretRefPaths(call.args));
  }
  if (call.app || !spec || !deps.registry.enabled(call.toolName) || !spec.available(visibility))
    return unavailable(deps.registry, call, visibility, !!spec, cols);
  const parsed = spec.input.safeParse(call.args);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .slice(0, 10)
      .map((i) => `${i.path.join('.') || '(input)'}: ${i.message}`)
      .join('; ');
    return {
      kind: 'rejected',
      errorCode: 'tool.invalid_input',
      modelText: `Error tool.invalid_input: ${issues}`,
      ...cols,
    };
  }
  const accepted = new Set(spec.acceptsSecretRefs?.args ?? []);
  const stray = secretRefPaths(parsed.data).filter((p) => !accepted.has(p));
  if (stray.length > 0) {
    return {
      kind: 'rejected',
      errorCode: 'tool.secret_ref_not_accepted',
      modelText: `Error tool.secret_ref_not_accepted: ${stray.join(', ')} does not accept secret references.`,
      ...cols,
    };
  }
  let operation: NativeOperation | undefined;
  if (spec.operation) {
    try {
      operation = await spec.operation(parsed.data, ctx);
    } catch (error) {
      const errorCode = asKodaError(error).code;
      const hint =
        errorCode === 'git.pr_from_fork'
          ? ' Specify both a remote and a branch you can write.'
          : '';
      return { kind: 'rejected', errorCode, modelText: 'Error ' + errorCode + hint, ...cols };
    }
  }
  const declared =
    operation?.declared ??
    (typeof spec.classes === 'function' ? await spec.classes(parsed.data, ctx) : spec.classes);
  const classes = deps.registry.effectiveFor(spec.name, declared);
  const requested = spec.requestedTimeoutMs?.(parsed.data);
  const timeoutMs = Math.min(requested ?? spec.timeout.defaultMs, spec.timeout.maxMs);
  const targetRaw = operation?.target ?? spec.view.target?.(parsed.data) ?? null;
  const facts =
    operation?.facts ?? (await decisionFactsFor(spec, parsed.data, classes, ctx, deps.db));
  if (spec.fileTargets) {
    const paths = spec.fileTargets(parsed.data, ctx);
    if (!paths)
      return {
        kind: 'rejected',
        errorCode: 'artifact.path_forbidden',
        modelText: 'Error artifact.path_forbidden: choose a path inside the output folder.',
        ...cols,
      };
    facts.fileTool = true;
    facts.paths = paths;
  }
  const canonical = JSON.parse(canonicalJson(deps.redactor.redactValue(parsed.data))) as unknown;
  const prepared: PreparedCall = {
    kind: 'ok',
    spec,
    input: parsed.data,
    classes,
    ...(operation ? { operation: bindFacts(operation, classes) } : {}),
    unknownSet: unknownSetOf(classes, {
      processSet: operation?.processSet ?? spec.processSet ?? false,
      remoteEffect: operation?.remoteEffect ?? false,
      homeCall: spec.homeCall ?? false,
    }),
    ...cols,
    canonicalArgs:
      canonical && typeof canonical === 'object' ? (canonical as Record<string, unknown>) : {},
    facts,
    target: targetRaw === null ? null : deps.redactor.redact(targetRaw).text.slice(0, 512),
    viewKind: spec.view.kind,
    timeoutMs,
  };
  return spec.connectedSearch ? connectedCall(deps, call, prepared, ctx.clock) : prepared;
}
