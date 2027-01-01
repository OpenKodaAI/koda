import { expect, it, onTestFinished, vi } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import * as engine from '../../engine';
import { desktopFixture } from './m4-fixture';
import { done } from './m4-proposal-fixture';
import { device } from './m5-grants-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]), device);

it('L07 §5.1: the model reads the instruction of a run that Koda started', async () => {
  const engineSpy = vi.spyOn(engine, 'createEngineRuns');
  onTestFinished(() => void engineSpy.mockRestore());
  const t = await desktop();
  const { agent, conversationId } = await t.chat('Rune', 'auto-edit');
  const runs = engineSpy.mock.results.at(-1)?.value as engine.EngineRuns;
  await t.load([done, done]);
  const start = (text: string, key: string) =>
    runs.ctx.db.write((tx) =>
      runs.work.start(tx, {
        trigger: 'task',
        purpose: 'routing',
        principal: 'system',
        unattended: true,
        instructionSource: 'agent',
        modeCap: { mode: 'ask', from: 'origin' },
        chainDepth: 1,
        depth: 0,
        parentRunId: null,
        rootRunId: null,
        retryOfRunId: null,
        taskId: null,
        automationRunId: null,
        lenderRunId: null,
        agentId: agent.id,
        conversationId,
        session: 'active',
        taint: ['task'],
        message: { author: { kind: 'system' }, blocks: [{ type: 'text', markdown: text }] },
        idempotencyKey: key,
      }),
    );
  const first = start('Prepare the harbour schedule', 'task:1');
  if (first.status !== 'queued') throw new Error('no run');
  await t.waitForRun(first.runId);
  const second = start('Now check the tides', 'task:2');
  if (second.status !== 'queued') throw new Error('no run');
  await t.waitForRun(second.runId);
  const prompts = (await t.calls()).map((call) => JSON.stringify(call['prompt']));
  expect(prompts[0]).toContain('Prepare the harbour schedule');
  expect(prompts[1]).toContain('Prepare the harbour schedule');
  expect(prompts[1]).toContain('Now check the tides');
  // L21 §5.1: the ledger says why the calls were made.
  expect(
    runs.ctx.db.conn
      .prepare('select distinct purpose from usage_events where run_id in (?, ?)')
      .pluck()
      .all(first.runId, second.runId),
  ).toEqual(['routing']);
});
