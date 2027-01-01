import { RUN_TERMINAL_STATES } from '@koda/contracts/entities/session';
import { afterAll, onTestFinished, beforeAll, describe, expect, it } from 'vitest';
import {
  defaultRoutes,
  startFakeProviderServer,
  type FakeProviderServer,
} from '../../../../test/fake-provider-http';
import { openChatTest } from '../testing';

let server: FakeProviderServer;
beforeAll(async () => {
  server = await startFakeProviderServer([...defaultRoutes]);
});
afterAll(() => server.close());

const open = (turns: object[]) => openChatTest(server.url, turns, onTestFinished);
type Chat = Awaited<ReturnType<typeof open>>;
const response = { stream: [{ text: 'complete' }], usage: { input: 20, output: 3 } };
const limit = { error: { kind: 'rate_limit', retryAfterS: 120 } };
const billing = { error: { kind: 'billing' } };

function events(h: Chat, runId: string, type: string) {
  const payloads = h.db
    .prepare('select payload from session_events where run_id = ? and type = ? order by seq')
    .pluck()
    .all(runId, type) as string[];
  return payloads.map((p) => JSON.parse(p) as unknown);
}

function notices(h: Chat, runId: string) {
  return h.db
    .prepare(
      "select json_extract(notice, '$.key') from messages where run_id = ? and author_kind = 'system' order by ord",
    )
    .pluck()
    .all(runId);
}

function told(h: Chat, runId: string) {
  const rows = h.db
    .prepare(
      "select notice ->> '$.params' from messages where run_id = ? and notice ->> '$.key' = 'run.notice.model_fallback' order by ord",
    )
    .pluck()
    .all(runId) as string[];
  return rows.map((params): unknown => JSON.parse(params));
}

async function sendToDecision(h: Chat, unattended = false) {
  const controller = new AbortController();
  onTestFinished(() => controller.abort());
  const stream = await h.client.sessions.events(
    { conversationId: h.conversationId },
    { signal: controller.signal },
  );
  try {
    // The subscription is lazy. Open it before send so immediate decisions are also observable.
    expect((await stream.next()).value).toMatchObject({ kind: 'live.snapshot' });
    const run = await h.send(unattended);
    for await (const item of stream) {
      if (item.kind !== 'event' || item.type !== 'run.state_changed' || item.runId !== run)
        continue;
      if (item.payload.to === 'held' || RUN_TERMINAL_STATES.some((s) => s === item.payload.to))
        return run;
    }
    throw new Error('Session ended before the routing decision');
  } finally {
    controller.abort();
  }
}

async function custom(h: Chat, turns: object[], contextWindow = 131_072) {
  const p = h.client.providers;
  const conn = (await p.addConnection({ kind: 'custom', name: 'API', baseUrl: h.url + '/v1' }))
    .value;
  const credential = (
    await p.addCredential({ connectionId: conn.id, kind: 'none', label: 'Custom endpoint' })
  ).value;
  expect((await p.test({ credentialId: credential.id })).value.ok).toBe(true);
  await p.syncModels({ connectionId: conn.id });
  const [first] = await p.models({ connectionId: conn.id, kind: 'chat' });
  if (!first) throw new Error('Custom fixture did not list a chat model');
  await p.setModelEnabled({ modelId: first.id, enabled: true });
  // This keyless test endpoint reports no context size. Supply the fixture's actual limit.
  h.write((tx) =>
    tx.conn
      .prepare(
        `update models set profile_json = json_set(profile_json, '$.contextWindow',?)
    where id=?`,
      )
      .run(contextWindow, first.id),
  );
  await h.client.test.fakeModel.load({ connectionId: conn.id, script: { turns } });
  return { modelId: first.id, providerId: conn.id };
}

describe('L04 §5.9 native fallback chain', () => {
  it.each([true, false])(
    'AC 12: agent then workspace, with a two-hop cap (last succeeds = %s)',
    async (lastOk) => {
      const h = await open([billing]);
      const agent = await h.local('Agent', [billing]);
      const workspace = await h.local('Workspace', [lastOk ? response : billing]);
      await h.agentFallback(agent.modelId);
      await h.client.providers.setFallback({
        modelId: workspace.modelId,
        enabled: true,
        allowCrossing: true,
      });
      const run = await sendToDecision(h);
      expect(h.ledger(run)).toHaveLength(3);
      expect(h.ledger(run)).toMatchObject(
        [h.primary, agent, workspace].map(({ modelId }) => ({ model_id: modelId })),
      );
      const hops = h.db
        .prepare('select fallback_hop from usage_events where run_id = ? order by rowid')
        .pluck();
      expect(hops.all(run)).toEqual([0, 1, 2]);
      expect(events(h, run, 'model.fallback')).toEqual([
        { from: h.primary.modelId, to: agent.modelId, reason: 'billing' },
        { from: agent.modelId, to: workspace.modelId, reason: 'billing' },
      ]);
      expect(notices(h, run)).toContain('run.notice.model_fallback');
      // A person reads names. The ids of the models are in the event of the log.
      const name = h.db
        .prepare(
          "select m.profile_json ->> '$.name' || ' (' || c.name || ')' from models m join provider_connections c on c.id = m.connection_id where m.id = ?",
        )
        .pluck();
      const [source, first, second] = [h.primary, agent, workspace].map((m) => name.get(m.modelId));
      expect(new Set([source, first, second]).size).toBe(3);
      expect(told(h, run)).toEqual([
        { from: source, to: first },
        { from: first, to: second },
      ]);
      expect(h.row(run)).toMatchObject(
        lastOk ? { status: 'completed' } : { status: 'held', hold_reason: 'usage-limit' },
      );
    },
  );

  it.each(['auth', 'timeout', 'overloaded'] as const)(
    'AC 27: %s can use a consented workspace fallback',
    async (kind) => {
      const h = await open([{ error: { kind } }]);
      const next = await h.local('Workspace', [response]);
      await h.client.providers.setFallback({
        modelId: next.modelId,
        enabled: true,
        allowCrossing: true,
      });
      await h.client.settings.set({ key: 'providers.maxRetries', value: 0 });
      const run = await sendToDecision(h);
      expect(h.row(run)).toMatchObject({
        status: 'completed',
        model_id: next.modelId,
        provider_connection_id: next.providerId,
      });
      expect(h.ledger(run)).toMatchObject([
        { model_id: h.primary.modelId },
        { model_id: next.modelId },
      ]);
      if (kind === 'auth')
        expect(
          h.db
            .prepare('select status from provider_credentials where id=?')
            .pluck()
            .get(h.credential.id),
        ).toBe('error');
    },
  );

  it('AC 12: skips an already tried primary even if selected as workspace fallback', async () => {
    const h = await open([billing, response]);
    const agent = await h.local('Agent', [billing]);
    await h.agentFallback(agent.modelId);
    await h.client.providers.setFallback({
      modelId: h.primary.modelId,
      enabled: true,
      allowCrossing: true,
    });
    const run = await sendToDecision(h);
    expect(h.row(run)).toMatchObject({ status: 'held', hold_reason: 'usage-limit' });
    expect(h.ledger(run)).toMatchObject([
      { model_id: h.primary.modelId },
      { model_id: agent.modelId },
    ]);
    expect(events(h, run, 'model.fallback')).toHaveLength(1);
  });

  it('AC 14: a signed rotation precedes a model switch', async () => {
    const h = await open([billing, response]);
    const other = await h.second();
    await h.client.providers.updateCredential({ id: other.id, rotateOnLimit: true });
    await h.agentFallback((await h.local('Unused', [response])).modelId);
    const run = await sendToDecision(h);
    expect(h.row(run)).toMatchObject({ status: 'completed' });
    expect(h.ledger(run)).toMatchObject([
      { credential_id: h.credential.id },
      { credential_id: other.id },
    ]);
    expect(events(h, run, 'model.fallback')).toEqual([]);
  });

  it('AC 14: an unsigned rotation cannot redirect a call', async () => {
    const h = await open([billing, response]);
    const other = await h.second();
    h.write((tx) =>
      tx.conn.prepare('update provider_credentials set rotate_on_limit=1 where id=?').run(other.id),
    );
    const run = await sendToDecision(h);
    expect(h.row(run)).toMatchObject({ status: 'held', hold_reason: 'usage-limit' });
    expect(h.ledger(run)).toMatchObject([{ credential_id: h.credential.id }]);
  });

  it.each([true, false])(
    'AC 26: unattended=%s requires per-hop consent before calling a billed provider',
    async (unattended) => {
      const h = await open([limit]);
      const target = await custom(h, [response]);
      await h.agentFallback(target.modelId, false);
      const run = await sendToDecision(h, unattended);
      expect(h.row(run)).toMatchObject({
        status: 'held',
        hold_reason: 'usage-limit',
        hold_until: h.clock.now() + 120_000,
        unattended: Number(unattended),
      });
      expect(h.ledger(run)).toHaveLength(1);
      expect(events(h, run, 'model.fallback_blocked')).toEqual([
        { to: target.modelId, reason: 'crossing' },
      ]);
      expect(notices(h, run)).toContain('run.notice.model_fallback_blocked');
      expect(
        (await h.client.test.fakeModel.calls({ connectionId: target.providerId })).calls,
      ).toHaveLength(0);
    },
  );

  it.each([true, false])(
    'AC 26: unattended=%s can use an explicitly signed API fallback',
    async (unattended) => {
      const h = await open([limit]);
      const target = await custom(h, [response]);
      await h.agentFallback(target.modelId);
      const run = await sendToDecision(h, unattended);
      expect(h.row(run)).toMatchObject({
        status: 'completed',
        error_code: null,
        unattended: Number(unattended),
      });
      expect(h.ledger(run)).toMatchObject([
        { source: 'local' },
        { source: 'api', model_id: target.modelId },
      ]);
    },
  );

  it('AC 26: a signed endpoint with too little context still cannot receive a request', async () => {
    const h = await open([billing]);
    const target = await custom(h, [response], 2_048);
    await h.agentFallback(target.modelId);
    const run = await sendToDecision(h);
    expect(h.row(run)).toMatchObject({ status: 'failed', error_code: 'context.prefix_too_large' });
    expect(
      (await h.client.test.fakeModel.calls({ connectionId: target.providerId })).calls,
    ).toHaveLength(0);
  });

  it.each(['agents', 'model_defaults'])(
    'AC 26: a forged %s grant cannot permit a hop',
    async (table) => {
      const h = await open([billing]);
      const next = await h.local('Second', [response]);
      if (table === 'agents') await h.agentFallback(next.modelId, false);
      else
        await h.client.providers.setFallback({
          modelId: next.modelId,
          enabled: true,
          allowCrossing: false,
        });
      h.write((tx) => tx.conn.prepare('update ' + table + ' set fallback_allow_crossing=1').run());
      const run = await sendToDecision(h);
      expect(h.row(run)).toMatchObject({ status: 'held', hold_reason: 'usage-limit' });
      expect(events(h, run, 'model.fallback_blocked')).toEqual([
        { to: next.modelId, reason: 'crossing' },
      ]);
      expect(h.ledger(run)).toHaveLength(1);
    },
  );
});
