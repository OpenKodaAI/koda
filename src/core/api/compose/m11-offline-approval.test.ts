import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture, turn } from './m4-fixture';

/** Try again on a question whose time ended while no Koda was open (L09 §5.8.2). */

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));

it('L09 AC 16, R5672: a retry right after the start waits for the size of the folder and asks again', async () => {
  const t = await desktop();
  const { conversationId } = await t.chat();
  await t.load([
    turn([{ toolCall: { name: 'write_file', args: { path: 'late.txt', content: 'x' } } }]),
    turn([{ text: 'Done' }]),
  ]);
  const { value } = await t.client.sessions.send({
    conversationId,
    text: 'Go',
    uploadIds: [],
    delivery: 'queue',
  });
  await t.waitForRun(value.runId, 'waiting_approval');
  const [asked] = (await t.client.approvals.list({ state: 'pending' })).items;
  if (!asked) throw new Error('nothing was asked');
  t.db.prepare('update approvals set expires_at = 1 where id = ?').run(asked.id);

  await t.restart();
  await t.waitForRun(value.runId, 'held');
  const { value: fresh } = await t.client.approvals.retry({ approvalId: asked.id });
  expect(fresh).toMatchObject({ state: 'pending', stepId: asked.stepId });
}, 60_000);
