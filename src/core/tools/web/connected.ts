import { ToolNameSchema, type ToolClass } from '@koda/contracts/entities/tool';
import type { ToolFacts } from '../../guardrails';
import type { Db } from '../../db';
import { isKodaError, KodaError } from '../../kernel';
import type { ConnectedOffer, SearchRequest } from '../../provider-net';
import type { ToolCallRequest } from '../ports';
import type { AnyToolSpec, ToolCtx } from '../registry/spec';
import { canonicalJson } from '../pipeline/calls';
import { sha256 } from '../registry/definition';
import { connectedInput } from './connected-schema';

type Scope = Pick<ToolCallRequest, 'runId' | 'agentId' | 'sessionId'>;
export interface SearchCandidate {
  name: string;
  tool: string;
  serverId: string;
  accountId: string | null;
  hash: string;
  configHash: string;
  classes: readonly ToolClass[];
  inputSchema: unknown;
  integration?: ToolFacts['integration'];
}

export interface ConnectedSearchPort {
  /** Only enabled, approved and currently authorized read targets, without starting servers. */
  candidates(scope: Scope): readonly SearchCandidate[];
  /** Revalidate the complete binding and access immediately before the MCP call. */
  call(candidate: SearchCandidate, input: Record<string, unknown>, ctx: ToolCtx): Promise<unknown>;
}

function compatible(candidate: SearchCandidate) {
  const { name, tool, serverId, configHash, hash, classes, accountId, inputSchema } = candidate;
  if (tool !== 'web_search' && tool !== 'search_web') return;
  if (
    !ToolNameSchema.safeParse(name).success ||
    !name.includes('__') ||
    !serverId ||
    !configHash ||
    !hash ||
    accountId === ''
  )
    return;
  if (!classes.length || !classes.every((c) => c === 'read' || c === 'network')) return;
  const input = connectedInput(inputSchema);
  if (!input) return;
  const binding = sha256(
    canonicalJson([name, tool, serverId, configHash, hash, classes, accountId, input.schema]),
  );
  return { binding, input, candidate };
}

export type ConnectedSearch = ReturnType<typeof createConnectedSearch>;
const MAX_PENDING = 1024;
function createConnectedSearch(
  db: Db,
  port: ConnectedSearchPort,
  native: AnyToolSpec['available'],
) {
  const current = db.conn.prepare(`
    select r.root_run_id as root,r.model_id as model,r.instruction_source as source,
      (select id from steps where run_id=r.id and kind='model' order by ord desc limit 1) as step,
      (select d.thread_key from engine_external_deliveries d join conversations c on d.conversation_id=c.id
         where d.run_id=r.id and d.conversation_id=r.conversation_id and d.message_id=r.input_message_id
         and d.instruction_source='external' and c.origin='bridge' and d.thread_key=c.external_thread_key limit 1) as delivery
    from runs r where r.id=? and r.agent_id=? and r.session_id=? and r.runtime='native'
    and r.status in ('running','waiting_approval','paused','held')`);
  function select(scope: Scope) {
    const row = current.get(scope.runId, scope.agentId, scope.sessionId) as
      | {
          root: string;
          model: string;
          source: string;
          step: string | null;
          delivery: string | null;
        }
      | undefined;
    if (!row) return;
    try {
      const candidates = port.candidates({
        runId: scope.runId,
        agentId: scope.agentId,
        sessionId: scope.sessionId,
      });
      let selected: ReturnType<typeof compatible>;
      for (const candidate of candidates) {
        if (
          row.source === 'external' &&
          (!candidate.accountId ||
            !candidate.integration ||
            !row.delivery?.startsWith(candidate.accountId + ':'))
        )
          continue;
        const match = compatible(candidate);
        if (!match) continue;
        if (selected) return;
        selected = match;
      }
      if (selected) return { ...selected, ...row };
    } catch {
      return;
    }
  }

  // Keep only opaque destination digests, never the query or a live grant. A restart
  // or eviction requires a new declaration instead of routing an old approval.
  const pending = new Map<
    string,
    { binding: string; step: string; model: string; toolStep?: string }
  >();
  const key = (runId: string, id: string) => JSON.stringify([runId, id]);
  function offer(request: SearchRequest): ConnectedOffer | undefined {
    const route = select(request);
    if (!route || route.step !== request.stepId || route.model !== request.modelId) return;
    return {
      schema: route.input.schema,
      bind(id) {
        const k = key(request.runId, id);
        if (
          request.signal.aborted ||
          !id ||
          id.length > 512 ||
          pending.get(k)?.step === request.stepId
        )
          throw new KodaError('provider.bad_response');
        if (pending.size >= MAX_PENDING) {
          const first = pending.keys().next().value;
          if (first !== undefined) pending.delete(first);
        }
        pending.set(k, { binding: route.binding, step: request.stepId, model: request.modelId });
      },
    };
  }
  // The provider id is scoped to a model step. An already recorded step cannot
  // consume an identically named call from a later turn, even on approval replay.
  const priorModel = db.conn
    .prepare(
      `
    select (select m.id from steps m where m.run_id=t.run_id and m.kind='model'
      and m.ord<t.ord order by m.ord desc limit 1)
    from steps t where t.id=? and t.run_id=?`,
    )
    .pluck();
  function resolve(call: ToolCallRequest) {
    if (!call.providerCallId) return;
    const k = key(call.runId, call.providerCallId);
    const ticket = pending.get(k);
    if (!ticket) return;
    const prior = priorModel.get(call.stepId, call.runId);
    if (prior !== undefined && prior !== ticket.step) return;
    const route = select(call);
    if (
      !route ||
      ticket.binding !== route.binding ||
      ticket.step !== route.step ||
      ticket.model !== route.model ||
      (ticket.toolStep && ticket.toolStep !== call.stepId)
    )
      return;
    ticket.toolStep = call.stepId;
    return route;
  }
  return {
    native,
    available: (scope: Scope) => !!select(scope),
    offer,
    resolve,
    async execute(call: ToolCallRequest, args: Record<string, unknown>, ctx: ToolCtx) {
      const route = resolve(call);
      if (!route || ctx.signal.aborted) throw new KodaError('tool.unavailable');
      let result: unknown;
      try {
        result = await port.call(route.candidate, args, ctx);
      } catch (error) {
        throw new KodaError(isKodaError(error) ? error.code : 'tool.unavailable');
      }
      if (ctx.signal.aborted || !resolve(call)) throw new KodaError('tool.unavailable');
      return result;
    },
  };
}

export function connectedSearchSpec(
  db: Db,
  spec: AnyToolSpec,
  port: ConnectedSearchPort,
): AnyToolSpec {
  if (spec.name !== 'web_search' || spec.origin !== 'native') throw new KodaError('core.internal');
  const connectedSearch = createConnectedSearch(db, port, spec.available);
  return {
    ...spec,
    connectedSearch,
    available: (ctx) =>
      spec.available(ctx) ||
      (!!ctx.runId && connectedSearch.available({ ...ctx, runId: ctx.runId })),
  };
}
