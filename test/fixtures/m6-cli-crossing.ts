import { vi } from 'vitest';
import { CONTEXT_CATEGORY_IDS, TurnContextRefSchema } from '@koda/contracts/entities/context';
import type { RuntimeEvent } from '@koda/contracts/entities/runtime';
import { KodaError } from '../../src/core/kernel';
import { attendedRun } from '../../src/core/engine/queue/check-run';
import { enqueueRun } from '../../src/core/engine/queue/enqueue';
import { PRV_B } from '../../src/core/engine/runs/testing';
import { ensureActive } from '../../src/core/engine/sessions/sessions';
import { fixture } from '../../src/core/engine/cli/testing';

export const cloud = PRV_B + ':model-b';
export function crossingFixture(db: Parameters<typeof fixture>[0]) {
  const h = fixture(db);
  const resetAt = h.clock.now() + 120_000;
  const grant = { modelId: cloud, allowCrossing: false };
  const credential = h.ids.next('crd');
  h.db.conn
    .prepare(
      "insert into provider_connections(id,brand,name,created_at,updated_at) values(?, 'anthropic', 'API',0,0)",
    )
    .run(PRV_B);
  h.db.conn
    .prepare(
      "insert into provider_credentials(id,connection_id,label,kind,created_at,updated_at) values(?,?,'API','api-key',0,0)",
    )
    .run(credential, PRV_B);
  const routing = h.ports.routing!;
  const cli = routing.select;
  routing.select = (run, unavailable) =>
    run.modelId === cloud
      ? {
          modelId: cloud,
          credentialId: credential,
          connectionId: PRV_B,
          runtime: 'native',
          effort: null,
          cooldownUntil: null,
        }
      : cli(run, unavailable);
  routing.fallbacks = () => [grant];
  routing.crosses = (from, to) => from.connectionId !== to.connectionId;
  routing.limit = vi.fn((_model, _code, hint) => hint);
  routing.permitted = (_id, _agent, model) => model.modelId !== cloud || grant.allowCrossing;
  h.ports.assembler.assemble = async (runId) => {
    const blobId = 'blb_' + '0'.repeat(64);
    return {
      turnContextBlobId: blobId,
      turnContext: TurnContextRefSchema.parse({
        runId,
        blobId,
        sha256: blobId.slice(4),
        tokens: 0,
        categories: Object.fromEntries(CONTEXT_CATEGORY_IDS.map((c) => [c, 0])),
      }),
      request: { messages: [], tools: [], providerOptions: {}, breakpoints: 0, prefixHash: '' },
      fresh: false,
      estimateTokens: 0,
      categories: {},
      rawTokens: 0,
    };
  };
  h.native.mockImplementation(async function* () {
    yield { type: 'text-delta', text: 'complete' };
    yield { type: 'finish', finishReason: 'stop', usage: { inputTokens: 10 }, usageEventId: null };
  });

  function schedule() {
    h.deps.context.messages.triggerPayload = () => 'scheduled request';
    const id = h.db.write((tx) =>
      enqueueRun(h.ctx, tx, {
        sessionId: ensureActive(h.ctx, tx, h.conversationId, 'system').id,
        conversationId: h.conversationId,
        agent: h.agents.get(h.agentId)!,
        provenance: { ...attendedRun('automation', 'system'), unattended: true },
      }),
    );
    h.core.scheduler.pass();
    return id;
  }

  async function tryTurn(events: RuntimeEvent[], unattended = false) {
    h.script.events = async function* (turn) {
      yield { type: 'turn.started', turnId: turn.turnId, model: 'model-a', effort: null };
      yield { type: 'text.delta', blockId: 'partial', text: 'unfinished' };
      yield* events;
      yield {
        type: 'turn.completed',
        turnId: turn.turnId,
        stopReason: events.some((e) => e.type === 'runtime.error') ? 'error' : 'end',
      };
    };
    const runId = unattended ? schedule() : h.send(h.conversationId, 'request').runId;
    const before = h.run(runId).session_id;
    await h.driver.start(runId);
    const row = h.run(runId);
    const notices = h.db.conn
      .prepare(
        "select json_extract(notice,'$.key') from messages where run_id=? and author_kind='system'",
      )
      .pluck()
      .all(runId);
    const hops = h.db.conn
      .prepare(
        "select type,payload from session_events where run_id=? and type like 'model.fallback%'",
      )
      .all(runId) as { type: string; payload: string }[];
    return {
      runId,
      before,
      row,
      notices,
      hops: hops.map((e) => ({ type: e.type, payload: JSON.parse(e.payload) })),
    };
  }

  return { ...h, grant, resetAt, apiCredential: credential, tryTurn };
}

export function rejected(reset?: number): RuntimeEvent {
  const params = reset === undefined ? {} : { params: { resetAt: reset } };
  return { type: 'runtime.error', error: new KodaError('provider.usage_limit', params).toJSON() };
}
