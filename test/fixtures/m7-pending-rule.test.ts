import { expect, it } from 'vitest';
import { desktopFixture, turn } from '../../src/core/api/compose/m4-fixture';
import { defaultRoutes, startFakeProviderServer } from '../fake-provider-http';

const PHONE = 'device:dev_01JF0000000000000000000000';
const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]), PHONE, [
  'read',
  'chat',
  'approve',
]);

/**
 * Settings → Permissions & safety against the real Core (L09 §5.7, §9): a rule that a phone makes
 * waits, and only this computer confirms or discards it. The screen makes the same calls.
 */
async function asked() {
  const t = await desktop();
  const { agent, conversationId } = await t.chat();
  const write = (path: string) =>
    turn([{ toolCall: { name: 'write_file', args: { path, content: 'x', create_dirs: true } } }]);
  const send = async (path: string) => {
    await t.load([write(path), turn([{ text: 'Done.' }])]);
    const { value } = await t.client.sessions.send({
      conversationId,
      text: 'Write it',
      uploadIds: [],
      delivery: 'queue',
    });
    return value.runId ?? '';
  };
  const runId = await send('docs/a.md');
  await t.waitForRun(runId, 'waiting_approval');
  const [card] = (await t.client.approvals.list({ state: 'pending' })).items;
  if (!card) throw new Error('nothing was asked');
  await t.device(PHONE).approvals.answer({ approvalId: card.id, answer: 'always-allow' });
  await t.waitForRun(runId);
  const rules = async () => (await t.client.guardrails.rules({})).items;
  const [rule] = await rules();
  if (!rule) throw new Error('the phone made no rule');
  expect(rule).toMatchObject({
    agentId: agent.id,
    status: 'pending_confirmation',
    source: 'approval',
    matcher: { kind: 'path', access: 'write' },
    preview: { key: 'guardrails.rule.preview.path', params: { access: 'write' } },
  });
  return { t, send, rules, rule };
}

it('L09 §5.7: a rule from a phone allows nothing until this computer confirms it', async () => {
  const { t, send, rules, rule } = await asked();
  const again = await send('docs/b.md');
  await t.waitForRun(again, 'waiting_approval');
  const [card] = (await t.client.approvals.list({ state: 'pending' })).items;
  await t.client.approvals.answer({ approvalId: card?.id ?? 'apr_', answer: 'deny' });
  await t.waitForRun(again);

  const answer = { ruleId: rule.id, accept: true };
  await expect(t.device(PHONE).guardrails.confirmRule(answer)).rejects.toMatchObject({
    code: 'rpc.forbidden',
  });
  const { value } = await t.client.guardrails.confirmRule(answer);
  expect(value).toMatchObject({ id: rule.id, status: 'active' });
  expect(await rules()).toMatchObject([{ id: rule.id, status: 'active', enabled: true }]);

  await t.waitForRun(await send('docs/c.md'));
  expect((await t.client.approvals.list({ state: 'pending' })).items).toEqual([]);
}, 60_000);

it('L09 §5.7: a discarded rule is gone', async () => {
  const { t, rules, rule } = await asked();
  await t.client.guardrails.confirmRule({ ruleId: rule.id, accept: false });
  expect(await rules()).toEqual([]);
}, 60_000);
