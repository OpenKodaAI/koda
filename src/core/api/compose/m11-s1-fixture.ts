import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from 'vitest';
import { RUN_FIXTURES } from '../../../../test/fixtures/runs';
import type { Desktop } from './m4-fixture';

/**
 * S1 of L28 §5.5 on a composed Core: an agent, a direct conversation, a message, a file that needs
 * an approval, the answer of the person, the reply and the rows of the ledger.
 */
export async function runS1(t: Desktop, name = 'Rune', model = t.model) {
  const { agent, conversationId } = await t.chat(name, 'ask', model);
  await t.load(RUN_FIXTURES.writeNeedsApproval.turns, model.providerId);
  const { value } = await t.client.sessions.send({
    ...{ conversationId, text: 'Write my notes', uploadIds: [], delivery: 'queue' },
  });
  const runId = value.runId ?? '';
  await t.waitForRun(runId, 'waiting_approval');
  const { outputDir } = (await t.client.agents.get({ id: agent.id })).storage;
  const file = join(realpathSync(outputDir), 'notes.md');
  expect(existsSync(file)).toBe(false);
  const { items } = await t.client.approvals.list({ state: 'pending' });
  const question = items.find((one) => one.runId === runId);
  if (!question) throw new Error('nobody was asked');
  await t.client.approvals.answer({ approvalId: question.id, answer: 'allow-once' });
  await t.waitForRun(runId);
  expect(readFileSync(file, 'utf8')).toBe('# Notes\n');
  const said = (await t.client.messages.list({ conversationId })).items;
  expect(JSON.stringify(said)).toContain('Done: notes.md is written.');
  expect(
    t.db
      .prepare('select purpose, status from usage_events where run_id = ? order by rowid')
      .all(runId),
  ).toEqual(Array.from({ length: 2 }, () => ({ purpose: 'chat', status: 'ok' })));
  return { agent, conversationId, runId };
}
