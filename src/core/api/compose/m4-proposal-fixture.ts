import { expect } from 'vitest';
import { turn, type Desktop } from './m4-fixture';

export const subject = {
  kind: 'fact',
  title: 'Polar route',
  content: 'Stop at the heliotrope observatory.',
} as const;
export const call = (name: string, args: object) => ({ toolCall: { name, args } });
export const done = turn([{ text: 'Request handled.' }]);

export async function ask(
  t: Desktop,
  conversationId: string,
  turns: object[],
  text = 'Prepare for the expedition.',
) {
  await t.load(turns);
  const {
    value: { runId },
  } = await t.client.sessions.send({ conversationId, text, uploadIds: [], delivery: 'queue' });
  expect(await t.terminalRun(runId)).toBe('completed');
  const usage = t.db
    .prepare("SELECT count(*) FROM usage_events WHERE purpose='chat' AND run_id=?")
    .pluck()
    .get(runId);
  expect(usage).toBe(turns.length);
  return runId;
}

export async function memoryBlocks(t: Desktop, conversationId: string) {
  const { items } = await t.client.messages.list({ conversationId });
  return items.flatMap((m) => m.blocks.filter((b) => b.type === 'memory'));
}
