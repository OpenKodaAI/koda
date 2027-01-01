import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { summary } from '../../../../test/fixtures/m5-workload';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture, turn, type Desktop } from './m4-fixture';
import { authorize, listed } from './m4-knowledge-fixture';

import { claudeDesktop, connectClaude, kind } from './m6-cli-fixture';

const server = () => startFakeProviderServer([listed, ...defaultRoutes]);
const desktop = desktopFixture(server);
const isolated = claudeDesktop(server);

async function newSession(app: Desktop, conversationId: string) {
  return (await app.client.sessions.clear({ conversationId })).value.sessionId;
}

const connected = async () => connectClaude(await isolated());

it('L05 AC 1, L09 AC 34: guardrails.enforcement binds the runtime to the actual session participant', async () => {
  const app = await desktop();
  const first = await app.chat('First'),
    second = await app.chat('Second');
  const agentId = first.agent.id;
  expect(
    (
      await app.client.guardrails.enforcement({
        agentId,
        sessionId: await newSession(app, first.conversationId),
      })
    ).runtime,
  ).toBe('native');
  await expect(
    app.client.guardrails.enforcement({
      agentId,
      sessionId: await newSession(app, second.conversationId),
    }),
  ).rejects.toMatchObject({ code: 'runtime.blocked_by_policy' });
});

it('L05 AC 17: a Providers registration is visible for review without starting the executable', async () => {
  const {
    client: { providers, runtimes },
  } = await isolated();
  const input = {
    kind: 'acp' as const,
    name: 'Local ACP candidate',
    acp: { command: process.execPath, args: ['--stdio'] },
    idempotencyKey: '01JM0CK0000000000000000093',
  };
  const added = await providers.addConnection(input);
  expect(await providers.addConnection(input)).toEqual(added);
  await expect(providers.addConnection({ ...input, name: 'Different' })).rejects.toMatchObject({
    code: 'idempotency.conflict',
  });
  const { id } = added.value;
  const registered = (await runtimes.list({})).filter((r) => r.acpAgent?.connectionId === id);
  expect(registered).toHaveLength(1);
  const candidate = registered[0];
  if (!candidate?.acpAgent) throw new Error('Missing ACP connection');
  expect(candidate.acpAgent).toMatchObject({ trusted: false, args: ['--stdio'] });
  expect(candidate.credentials).toEqual([]);
  await expect(runtimes.detect({ kind: candidate.kind })).rejects.toMatchObject({
    code: 'runtime.blocked_by_policy',
  });
  await providers.removeConnection({ id });
  expect((await runtimes.list({})).some((r) => r.acpAgent?.connectionId === id)).toBe(false);
});

it('L05 §3: missing agents and wrong participants never create full-access acknowledgements', async () => {
  const app = await desktop();
  const { client, db } = app;
  const { conversationId } = await app.chat('Actual participant');
  const sessionId = await newSession(app, conversationId);
  const agentId = 'agt_01JM0CK0000000000000000082';
  const acknowledge = (session?: string) =>
    client.runtimes.acknowledgeFullAccess({
      target: session ? { sessionId: session, agentId } : { agentId },
      rows: [{ key: 'egress', letter: 'N' }],
      ackVersion: 1,
    });
  await expect(client.guardrails.enforcement({ agentId })).rejects.toMatchObject({
    code: 'agent.not_found',
  });
  await expect(client.guardrails.enforcement({ agentId, sessionId })).rejects.toMatchObject({
    code: 'runtime.blocked_by_policy',
  });
  await expect(acknowledge()).rejects.toMatchObject({ code: 'agent.not_found' });
  await expect(acknowledge(sessionId)).rejects.toMatchObject({ code: 'runtime.blocked_by_policy' });
  expect(db.prepare('select count(*) from runtime_full_access_acks').pluck().get()).toBe(0);
});

it('L05 AC 4: isolated Core returns honest subscription options and cannot silently find a local installation', async () => {
  const { client } = await desktop();
  expect((await client.runtimes.detect({ kind })).value[0]).toMatchObject({
    kind,
    installed: false,
    flagEnabled: false,
  });
  expect(await client.providers.subscriptionOptions({})).toContainEqual(
    expect.objectContaining({ runtime: kind, installed: false, signedIn: false }),
  );
  await expect(
    client.runtimes.setFlag({ kind, enabled: true, disclosureVersion: 1 }),
  ).rejects.toMatchObject({ code: expect.stringMatching(/^runtime\./) });
});

it.skipIf(process.platform === 'win32')(
  'L05 AC 11, L09 §5.13: ask at the exact equivalent limit then resume only after an extension',
  async () => {
    const { app, client, conversationId } = await connected();
    const {
      value: { runId },
    } = await send(app, conversationId, 'Spend one run budget');
    await app.waitForRun(runId, 'waiting_approval');
    const card = (await client.approvals.list({ state: 'pending' })).items.find(
      (item) => item.runId === runId && item.kind === 'budget',
    );
    expect(card).toBeDefined();
    if (!card) throw new Error('Expected a budget decision');
    expect(received(app)).toHaveLength(1);
    expect(
      app.db.prepare('select equivalent_micro from usage_events where run_id=?').pluck().all(runId),
    ).toEqual([5_000_000]);
    await client.approvals.answer({ approvalId: card.id, answer: 'extend' });
    await app.waitForRun(runId);
    expect(received(app)).toHaveLength(2);
    expect(
      app.db
        .prepare('select sum(equivalent_micro) from usage_events where run_id=?')
        .pluck()
        .get(runId),
    ).toBe(5_010_000);
    expect(await app.calls()).toHaveLength(0);
  },
);

it.runIf(process.platform !== 'win32' && process.env['KODA_RUNTIME_BENCH'] === 'local')(
  'L05 §8: a kept process completes the next local turn in one second',
  { timeout: 60000 },
  async ({ annotate }) => {
    const { app, conversationId } = await connected();
    const samples = [];
    for (let i = 0; i <= 20; i++) {
      const before = performance.now();
      const {
        value: { runId },
      } = await send(app, conversationId, 'A short question ' + i);
      app.clock.advance(0);
      expect(await app.terminalRun(runId)).toBe('completed');
      samples.push(performance.now() - before);
    }
    const stats = summary(samples);
    const worst = Math.max(...samples.slice(1));
    await annotate(JSON.stringify({ stats, worst }));
    const calls = received(app);
    expect(calls).toHaveLength(21);
    expect(new Set(calls).size).toBe(1);
    expect(worst).toBeLessThanOrEqual(1000);
  },
);

it.skipIf(process.platform === 'win32').each([false, true])(
  'L04 AC 26: billed fallback on a live exhausted CLI requires crossing consent (%s)',
  async (allowCrossing) => {
    const { app, conversationId, client } = await connected();
    const { providers } = client;
    const openai = (await providers.list({})).find((c) => c.brand === 'openai');
    if (!openai) throw new Error('Missing test connection');
    await authorize(app, openai.id, 'Loopback');
    await providers.syncModels({ connectionId: openai.id });
    const model = (await providers.models({ connectionId: openai.id })).find(
      (row) => row.slug === 'gpt-5.4-mini',
    );
    if (!model) throw new Error('Missing billed fallback');
    const modelId = model.id;
    await providers.setModelEnabled({ modelId, enabled: true });
    await providers.setFallback({ modelId, enabled: true, allowCrossing });
    await app.load([turn([{ text: 'complete' }])], openai.id);
    const resetS = Math.floor(app.clock.now() / 1000) + 7200;
    const {
      value: { runId },
    } = await send(app, conversationId, 'Quota window ' + resetS);
    await app.waitForRun(runId, allowCrossing ? 'completed' : 'held');
    const run = app.db
      .prepare('select status,model_id,hold_reason,hold_until from runs where id=?')
      .get(runId);
    expect(run).toMatchObject(
      allowCrossing
        ? { status: 'completed', model_id: modelId }
        : { status: 'held', hold_reason: 'usage-limit', hold_until: resetS * 1000 },
    );
    const called = await app.calls(openai.id);
    expect(called).toHaveLength(allowCrossing ? 1 : 0);
    expect(received(app)).toHaveLength(1);
    const events = app.db
      .prepare(
        "select type from session_events where run_id=? and type in ('model.fallback_blocked','model.fallback') order by seq",
      )
      .pluck()
      .all(runId);
    expect(events).toEqual([allowCrossing ? 'model.fallback' : 'model.fallback_blocked']);
  },
);

function received(app: Desktop) {
  return readFileSync(join(app.home, 'received'), 'utf8').trim().split('\n');
}

function send(app: Desktop, conversationId: string, text: string) {
  return app.client.sessions.send({ conversationId, text, delivery: 'queue', uploadIds: [] });
}

it.skipIf(process.platform === 'win32')(
  'L05 AC 4, L05 AC 18, L04 AC 19: host discovery, subscription, agent policy and revocation share one installation',
  async () => {
    const { app, client, target: agent, activate, conversationId } = await connected();
    const target = { ...agent, sessionId: await newSession(app, conversationId) };
    expect(await client.runtimes.capabilities(target)).toMatchObject({
      models: expect.arrayContaining(['sonnet']),
      resume: true,
    });
    const view = await client.guardrails.enforcement(target);
    expect(view.runtime).toBe(kind);
    expect(view.rows.length).toBeGreaterThan(0);
    expect(await client.providers.subscriptionOptions({})).toContainEqual(
      expect.objectContaining({ runtime: kind, signedIn: true, flagEnabled: true }),
    );
    await activate(false);
    expect(await client.providers.subscriptionOptions({})).toContainEqual(
      expect.objectContaining({ runtime: kind, flagEnabled: false }),
    );
    expect(await app.calls()).toHaveLength(0);
  },
);

it.skipIf(process.platform === 'win32')(
  'L05 §8: two subscription turns reuse one isolated process and both write actual usage',
  async () => {
    const { app, conversationId } = await connected();
    for (const text of ['Hello', 'Continue']) {
      const {
        value: { runId },
      } = await send(app, conversationId, text);
      await app.waitForRun(runId);
      expect(
        app.db
          .prepare(
            'select runtime,source,equivalent_micro,billed_micro from usage_events where run_id=?',
          )
          .all(runId),
      ).toEqual([
        { runtime: kind, source: 'subscription', equivalent_micro: 10000, billed_micro: 0 },
      ]);
    }
    const calls = received(app);
    expect(calls).toHaveLength(2);
    expect(new Set(calls).size).toBe(1);
    expect(await app.calls()).toHaveLength(0);
  },
);
