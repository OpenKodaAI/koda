import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture, turn } from './m4-fixture';
import { SessionIdSchema } from '@koda/contracts/entities/session';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));

it('L02 §5.12: guardrails include the live quota projection and never grant an unknown measurement', async () => {
  const t = await desktop();
  const { agent, conversationId } = await t.chat();
  await t.client.agents.update({
    id: agent.id,
    rev: agent.rev,
    patch: { permissions: { mode: 'auto-edit' } },
  });
  const args = { path: 'quota-note.txt', content: 'note' };
  await t.load([turn([{ toolCall: { name: 'write_file', args } }]), turn([{ text: 'Done.' }])]);
  const {
    value: { runId },
  } = await t.client.sessions.send({
    conversationId,
    text: 'Write a note.',
    uploadIds: [],
    delivery: 'queue',
  });
  await t.waitForRun(runId);
  expect(t.db.prepare('select status from tool_calls where run_id=?').pluck().get(runId)).toBe(
    'done',
  );
  const sessionId = SessionIdSchema.parse(
    t.db.prepare('select session_id from runs where id=?').pluck().get(runId),
  );
  const explain = async () =>
    (await t.client.guardrails.explain({ sessionId, toolName: 'write_file', args })).reasons;
  expect(await explain()).not.toContain('storage_full');
  const limit = (await t.client.agents.storage({ id: agent.id, recount: true })).limitBytes!;
  t.db
    .prepare(
      'update agent_storage_usage set knowledge_bytes=?,memory_bytes=2,cache_bytes=3 where agent_id=?',
    )
    .run(limit - 5, agent.id);
  expect(await explain()).toContain('storage_full');
  t.db
    .prepare('update agent_storage_usage set knowledge_bytes=0,recounted_at=null where agent_id=?')
    .run(agent.id);
  expect(await explain()).toContain('storage_full');
  await t.client.agents.storage({ id: agent.id, recount: true });
  expect(await explain()).not.toContain('storage_full');
});
