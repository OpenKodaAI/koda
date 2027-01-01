import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { createMockCore, fixtureId } from '..';
import { seededModelId } from '../providers-seed';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

it('L21 AC 6: a subscription fixture reports the equivalent at each call, never a billed amount', async () => {
  const core = createMockCore({ params: new URLSearchParams('live=off') });
  onTestFinished(() => core.dispose());
  const { client } = core;
  const conversationId = fixtureId('cnv', 'dm-nova');
  const modelId = seededModelId('anthropic', 'claude-opus-5-5');
  // The demo already has the calls of this day.
  const before = await client.usage.today({});
  const send = async (input: number) => {
    await client.providers.setPriceOverride({
      catalogueKey: 'anthropic/claude-opus-5-5',
      rule: { currency: 'USD', base: { input, output: 5_000_000 } },
    });
    const {
      value: { runId },
    } = await client.sessions.send({
      conversationId,
      text: 'fixture:textReply',
      uploadIds: [],
      delivery: 'queue',
    });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await client.runs.get({ id: runId })).toMatchObject({ state: 'completed', modelId });
    const after = await client.usage.today({});
    return {
      requests: after.requests - before.requests,
      cliTurns: after.cliTurns - before.cliTurns,
      tokens: after.tokens - before.tokens,
      equivalentMicro: (after.equivalentMicro ?? NaN) - (before.equivalentMicro ?? NaN),
      billedMicro: (after.billedMicro ?? NaN) - (before.billedMicro ?? NaN),
      unpricedRequests: after.unpricedRequests - before.unpricedRequests,
    };
  };
  // The text fixture reports 120 input and 8 output tokens per call.
  expect.soft(await send(1_000_000)).toMatchObject({
    requests: 1,
    cliTurns: 1,
    tokens: 128,
    equivalentMicro: 160,
    billedMicro: 0,
    unpricedRequests: 0,
  });
  expect(await send(2_000_000)).toMatchObject({
    requests: 2,
    cliTurns: 2,
    tokens: 256,
    equivalentMicro: 440,
    billedMicro: 0,
    unpricedRequests: 0,
  });
});

it('L05 AC 32 caps queued CLI work on revocation and refuses Full Access on tainted input', async () => {
  const core = createMockCore({ params: new URLSearchParams('live=off') });
  onTestFinished(() => core.dispose());
  const { sessions, runs, guardrails, runtimes } = core.client;
  const conversationId = fixtureId('cnv', 'dm-nova');
  const conversation = core.state.conversation(conversationId);
  conversation.permissionMode = 'full-access';
  const log = core.sim.sessions.log(conversationId);
  const target = { sessionId: log.sessionId };
  const view = await guardrails.enforcement({ agentId: fixtureId('agt', 'nova') });
  const rows = view.fullAccess.unenforced.map((r) => ({ key: r.guardrail, letter: r.level }));
  const grant = () => runtimes.acknowledgeFullAccess({ target, rows, ackVersion: 1 });
  const send = async () => {
    const { value } = await sessions.send({
      conversationId,
      text: 'fixture:textReply',
      uploadIds: [],
      delivery: 'queue',
    });
    return value.runId;
  };
  const effective = async () => {
    const current = (await sessions.list({ conversationId })).at(-1)?.notEnforced;
    const { conversations } = core.client;
    const detail = await conversations.get({ id: conversationId });
    const list = await conversations.list({});
    const entry = list.items.find((c) => c.id === conversationId);
    expect(entry).toBeDefined();
    expect(entry?.notEnforced ?? []).toEqual(current);
    expect(detail.conversation.notEnforced ?? []).toEqual(current);
    return current;
  };
  await grant();
  const first = await send();
  const queued = await send();
  expect(await runs.get({ id: first })).toMatchObject({
    runtime: 'claude-cli',
    permissionMode: 'full-access',
  });
  expect(await effective()).toContain('approval');
  await runtimes.revokeFullAccess({ runtime: 'claude-cli' });
  for (const id of [first, queued])
    expect((await runs.get({ id })).permissionMode).toBe('auto-edit');
  expect(await effective()).toEqual([]);
  await vi.advanceTimersByTimeAsync(10000);
  await grant();
  log.tainted.add(log.sessionId);
  expect((await runs.get({ id: await send() })).permissionMode).toBe('auto-edit');
  expect(await effective()).toEqual([]);
});
