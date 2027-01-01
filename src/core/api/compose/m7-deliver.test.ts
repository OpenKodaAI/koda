import { expect, it, onTestFinished, vi } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import * as engine from '../../engine';
import { desktopFixture } from './m4-fixture';
import { done } from './m4-proposal-fixture';
import { device } from './m5-grants-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]), device);

it('L06 AC 63: a tainted result taints the chat that receives it and is wrapped in its next request', async () => {
  const engineSpy = vi.spyOn(engine, 'createEngineRuns');
  onTestFinished(() => void engineSpy.mockRestore());
  const t = await desktop();
  const runs = () => engineSpy.mock.results.at(-1)?.value as engine.EngineRuns;
  const from = await t.chat('Rune', 'ask');
  const to = await t.chat('Mira', 'ask');
  await t.load([done]);
  const sent = await t.client.sessions.send({
    conversationId: from.conversationId,
    text: 'Prepare the report',
    uploadIds: [],
    delivery: 'queue',
  });
  const runId = sent.value.runId;
  if (!runId) throw new Error('no run');
  await t.waitForRun(runId);

  // The Core stops between the last message of the run and its delivery.
  await t.restart(true);
  await t.load([done]);
  const { db } = runs().ctx;
  const fromMessageId = db.conn
    .prepare("select id from messages where run_id=? and author_kind='agent'")
    .pluck()
    .get(runId) as string;
  // The caller's own row is the lock: here a meta key, `automation_runs.delivered_at` in L18.
  const deliver = (taint: 'clean' | 'tainted', key: string) =>
    db.write((tx) => {
      const mark = tx.conn
        .prepare("insert or ignore into kernel_meta (key, value, updated_at) values (?, '1', 0)")
        .run(key);
      if (mark.changes === 0) return null;
      return runs().deliveries.post(tx, {
        conversationId: to.conversationId,
        agentId: to.agent.id,
        runId,
        taint,
        content: { fromMessageId },
      });
    });
  const before = db.conn.prepare('select count(*) from runs').pluck().get();
  const posted = deliver('tainted', 'first');
  if (posted?.status !== 'posted') throw new Error('refused');
  expect(deliver('tainted', 'first')).toBeNull();
  expect(db.conn.prepare('select count(*) from runs').pluck().get()).toBe(before);
  const taint = () =>
    db.conn
      .prepare('select state, sources from session_taint where session_id=?')
      .get(posted.sessionId);
  expect(taint()).toEqual({ state: 'tainted', sources: JSON.stringify([`delivered:${runId}`]) });
  // A clean delivery never lowers it.
  deliver('clean', 'second');
  expect(taint()).toMatchObject({ state: 'tainted' });

  const next = await t.client.sessions.send({
    conversationId: to.conversationId,
    text: 'What does it say?',
    uploadIds: [],
    delivery: 'queue',
  });
  if (!next.value.runId) throw new Error('no run');
  await t.waitForRun(next.value.runId);
  const calls = await t.calls();
  const prompt = JSON.stringify(calls.at(-1)?.['prompt']);
  expect(prompt).toContain(`run:${runId}`);
  expect(prompt.split('[Mira]:')).toHaveLength(3);
  expect(prompt.split(`run:${runId}`)).toHaveLength(2);
});
