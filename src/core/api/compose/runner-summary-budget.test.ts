import { it, expect } from 'vitest';
import { searchFixture } from './runner-search-fixture';
import { compactionAttempts, searchFrames } from '../../../../test/fixtures/anthropic-search';

it('L07 AC 7: the composed estimate preserves a numeric conversation threshold', async ({
  signal,
}) => {
  const h = await searchFixture(signal);
  await h.client.conversations.update({ id: h.dm.id, autoCompact: 0.5 });
  await h.send();
  expect(h.db.prepare('select auto_compact from context_snapshots').pluck().get()).toBe('0.50');
});

async function history(signal: AbortSignal) {
  const h = await searchFixture(signal);
  const conversationId = h.dm.id;
  const daily = (limitMicroUsd: number) =>
    h.client.guardrails.setBudget({ scope: 'agent-day', agentId: h.agent.id, limitMicroUsd });
  await h.send(true, ' apricot'.repeat(1800));
  await h.send(false, ' pear'.repeat(4000));
  await h.client.conversations.update({ id: conversationId, autoCompact: 0.5 });
  h.window(h.modelId, 16384);
  await daily(10_000);
  const start = h.server.requests.length;
  const paid = () => h.server.requests.slice(start).filter((r) => r.path === '/v1/messages').length;
  const charges = () =>
    h.db
      .prepare("select root_run_id,run_id,status from usage_events where purpose='compaction'")
      .all();
  return { ...h, conversationId, daily, paid, charges };
}

it('L07 AC 24: manual summaries over the agent-day limit issue no request and leave history intact', async ({
  signal,
}) => {
  const h = await history(signal);
  const { value } = await h.client.context.compact({ conversationId: h.conversationId });
  const job = () =>
    h.db.prepare('select status,error_code from compactions where id=?').get(value.compactionId);
  await expect.poll(job).toMatchObject({ status: 'failed' });
  expect(h.paid()).toBe(0);
  expect(job()).toMatchObject({ error_code: 'context.budget_paused' });
  expect(h.charges()).toEqual([]);
  expect(
    h.db.prepare("select count(*) from compactions where status='applied'").pluck().get(),
  ).toBe(0);
});

it('L28 S14: the daily cap holds automatic compaction before any call and resumes the same run', async ({
  signal,
}) => {
  const h = await history(signal);
  const {
    value: { runId },
  } = await h.client.sessions.send({
    conversationId: h.conversationId,
    text: ' pluot'.repeat(1000),
    uploadIds: [],
    delivery: 'queue',
  });
  const row = () => h.db.prepare('select status,hold_reason from runs where id=?').get(runId);
  h.clock.advance(0);
  await expect.poll(row).toMatchObject({ status: 'held', hold_reason: 'budget' });
  expect(h.paid()).toBe(0);
  expect(h.charges()).toEqual([]);
  expect(h.db.prepare('select error_code from compactions where run_id=?').pluck().get(runId)).toBe(
    'context.budget_paused',
  );
  h.server.script(
    'POST',
    '/v1/messages',
    compactionAttempts(searchFrames.slug)[1]!,
    searchFrames.reply([], 0),
  );
  await h.daily(2_000_000);
  h.clock.advance(0);
  await expect.poll(row).toMatchObject({ status: 'completed' });
  expect(h.paid()).toBe(2);
  expect(h.charges()).toEqual([{ run_id: runId, root_run_id: runId, status: 'ok' }]);
});

it('L09 §5.13: a summary over the run limit asks for an extension without starting the network request', async ({
  signal,
}) => {
  const h = await history(signal);
  await h.daily(2_000_000);
  await h.client.guardrails.setBudget({ scope: 'run', agentId: h.agent.id, limitMicroUsd: 10_000 });
  const {
    value: { runId },
  } = await h.client.sessions.send({
    conversationId: h.conversationId,
    text: ' pluot'.repeat(1000),
    uploadIds: [],
    delivery: 'queue',
  });
  h.clock.advance(0);
  const row = () => h.db.prepare('select status from runs where id=?').pluck().get(runId);
  await expect.poll(row).toBe('waiting_approval');
  const pending = (await h.client.approvals.list({ state: 'pending' })).items.find(
    (a) => a.runId === runId && a.kind === 'budget',
  );
  if (!pending) throw new Error('Missing run budget decision');
  expect(h.paid()).toBe(0);
  expect(h.charges()).toEqual([]);
  expect(h.db.prepare('select error_code from compactions where run_id=?').pluck().get(runId)).toBe(
    'context.budget_paused',
  );
  await h.client.approvals.answer({ approvalId: pending.id, answer: 'stop' });
  await expect.poll(row).not.toBe('waiting_approval');
  expect(h.paid()).toBe(0);
});
