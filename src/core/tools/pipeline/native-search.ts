import * as z from 'zod';
import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import type { NativeSearch, SearchRequest, SearchReceipt } from '../../provider-net';
import type { ToolCallRequest, ToolCallOutcome } from '../ports';
import { createRunUrls, recordSearch, searchResults, type SearchResult } from '../web';
import { WebSearchInputSchema } from '../web/web-search';
import { availability } from '../registry/availability';
import { argsColumns, type PreparedCall } from './prepare';
import type { PipelineDeps } from './pipeline';
import { remainingCalls } from './step';

export interface SearchDelivery {
  results: SearchResult[];
  record(tx: WriteTx): void;
}
type Receive = (
  call: ToolCallRequest,
  signal: AbortSignal,
  delivery: SearchDelivery,
) => Promise<ToolCallOutcome>;
const previous = z.object({
  step_id: z.string(),
  status: z.string(),
  args_digest: z.string(),
  tool_name: z.string(),
  model_step: z.string(),
});
const toolName = 'web_search';

// Receipt data is available only to this execution. It never enters the model's input schema,
// replay arguments or the shared registry.
export function attachSearch(call: PreparedCall, delivery: SearchDelivery): PreparedCall {
  if (call.spec.name !== toolName) throw new KodaError('provider.bad_response');
  return {
    ...call,
    onFinish: delivery.record,
    spec: {
      ...call.spec,
      execute: async () => ({
        output: { results: delivery.results },
        untrusted: { source: toolName, origin: null },
      }),
    },
  };
}

export function nativeSearch(deps: PipelineDeps, receive: Receive): NativeSearch {
  const grants = new WeakMap<AbortSignal, SearchRequest>();
  const urls = createRunUrls(deps);
  const root = deps.db.conn
    .prepare(
      `
    select r.root_run_id from runs r join steps s on r.id=s.run_id and s.session_id=r.session_id
    where r.id=? and r.agent_id=? and r.session_id=? and s.id=? and s.kind='model'
      and r.status='running' and s.status='running'
  `,
    )
    .pluck();
  const connectedOrigin = deps.db.conn.prepare(`
    select 1 from tool_calls t join guardrail_decisions d on d.run_id=t.run_id and d.step_id=t.step_id
    where t.step_id=? and t.tool_name='web_search' and d.tool_name<>'web_search'
      and d.decision in ('allow','ask') limit 1`);
  const prior = deps.db.conn.prepare(`
    select c.step_id,c.status,c.args_digest,c.tool_name,
      (select m.id from steps m where m.run_id=t.run_id and m.kind='model' and m.ord<t.ord order by m.ord desc limit 1) model_step
    from tool_calls c join steps t on c.step_id=t.id
      where c.run_id=? and c.provider_call_id=? order by t.ord desc limit 1`);
  function active(r: SearchRequest) {
    if (deps.killSwitch.isEngaged() || r.signal.aborted) return;
    const id = root.get(r.runId, r.agentId, r.sessionId, r.stepId);
    return typeof id === 'string' ? id : undefined;
  }

  function allowed(r: SearchRequest, backend: 'native' | 'connected') {
    const spec = deps.registry.spec(toolName);
    if (!deps.ids || !spec || !deps.registry.enabled(toolName) || !active(r)) return false;
    const available =
      backend === 'native' ? (spec.connectedSearch?.native ?? spec.available) : spec.available;
    if (
      spec.origin !== 'native' ||
      typeof spec.classes === 'function' ||
      !available(availability(deps.db, r))
    )
      return false;
    // The provider has not generated a query yet. Never use a placeholder as a policy fact.
    return (
      deps.guardrails.decide({
        runId: r.runId,
        agentId: r.agentId,
        sessionId: r.sessionId,
        stepId: r.stepId,
        toolName,
        classes: deps.registry.effectiveFor(toolName, spec.classes),
        args: {},
        argsDigest: argsColumns(deps.redactor, {}).argsDigest,
      }).decision === 'allow'
    );
  }

  async function duplicate(r: SearchReceipt, args: unknown, results: SearchResult[]) {
    const row = prior.get(r.runId, r.callId);
    if (!row) return false;
    const match = previous.safeParse(row).data;
    if (
      !match ||
      match.status !== 'done' ||
      match.tool_name !== toolName ||
      match.model_step !== r.stepId ||
      match.args_digest !== argsColumns(deps.redactor, args).argsDigest
    )
      throw new KodaError('provider.bad_response');
    // The same vendor id may be redelivered after a transport failure. Compare the
    // complete stored public projection, including the tail beyond the result preview.
    const expected = deps.redactor.redact(JSON.stringify({ results })).text;
    const persisted = await deps.results.page(match.step_id, 0, Buffer.byteLength(expected) + 1);
    if (persisted.nextOffset !== null || persisted.text !== expected)
      throw new KodaError('provider.bad_response');
    return true;
  }

  return {
    connected(r) {
      const port = deps.registry.spec(toolName)?.connectedSearch;
      if (!port || !allowed(r, 'connected') || remainingCalls(deps.db, r.runId) < 1) return;
      return port.offer(r);
    },
    remaining: (r) => remainingCalls(deps.db, r.runId),
    enabled(r) {
      grants.delete(r.signal);
      if (!allowed(r, 'native')) return false;
      grants.set(r.signal, r);
      return true;
    },
    connectedOrigin: (stepId) => !!connectedOrigin.get(stepId),
    allowHistory(r, stepId) {
      const source = deps.results.searchOrigin(stepId);
      return (
        !!active(r) &&
        source?.stepId === stepId &&
        source.sessionId === r.sessionId &&
        source.agentId === r.agentId &&
        source.modelId === r.modelId
      );
    },
    async completed(r) {
      const grant = grants.get(r.signal);
      const rootId = active(r);
      if (r.signal.aborted || deps.killSwitch.isEngaged()) throw new KodaError('rpc.cancelled');
      if (!rootId || !deps.ids || grant?.stepId !== r.stepId || grant.modelId !== r.modelId)
        throw new KodaError('guardrail.denied');
      const args = { query: r.query };
      if (!WebSearchInputSchema.safeParse(args).success)
        throw new KodaError('provider.bad_response');
      const results = searchResults(r.results);
      if (await duplicate(r, args, results)) return;
      if (remainingCalls(deps.db, r.runId) < 1) throw new KodaError('provider.bad_response');
      const call = {
        runId: r.runId,
        agentId: r.agentId,
        sessionId: r.sessionId,
        stepId: deps.ids.next('stp'),
        toolName,
        providerCallId: r.callId,
        args,
      };
      const result = await receive(call, r.signal, {
        results,
        record(tx) {
          recordSearch(urls, tx, rootId, r.results);
        },
      });
      if (result.status !== 'done') throw new KodaError('guardrail.denied');
    },
  };
}
