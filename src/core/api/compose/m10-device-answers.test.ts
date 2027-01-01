import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { RUN_FIXTURES } from '../../../../test/fixtures/runs';
import { desktopFixture, turn, type Desktop } from './m4-fixture';
import { call, done } from './m4-proposal-fixture';
import { POLL, remoteOf } from './m10-remote-fixture';
import { EVERY, refusal } from './m10-trust-fixture';

/** What a phone may say to the questions and the runs of agents (L24 §3.4, L09 §5.1, §5.8). */

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));
type Mode = 'ask' | 'auto-edit' | 'full-access';

async function open(mode: Mode = 'ask') {
  const t = await desktop();
  const { agent, conversationId } = await t.chat();
  // A command is judged also on a computer that has no sandbox for the Core of a test.
  await t.client.guardrails.setAllowUnsandboxed({ value: true, acknowledge: true });
  if (mode !== 'ask')
    await t.client.agents.update({
      id: agent.id,
      rev: agent.rev,
      patch: { permissions: { mode } },
    } as Parameters<typeof t.client.agents.update>[0]);
  const remote = await remoteOf(t);
  const phone = await remote.device(EVERY);
  const send = async (who: Desktop['client'], delivery: 'queue' | 'steer' = 'queue') =>
    (await who.sessions.send({ conversationId, text: 'Go on', uploadIds: [], delivery })).value;
  return { t, agent, conversationId, phone, remote, send };
}
/** The question that a run waits with. */
async function question(t: Desktop, runId: string) {
  await t.waitForRun(runId, 'waiting_approval');
  const { items } = await t.client.approvals.list({ state: 'pending' });
  const found = items.find((one) => one.runId === runId);
  if (!found) throw new Error('no question');
  return found;
}
const run = (t: Desktop, id: string) =>
  t.db
    .prepare(
      'select status, permission_mode as mode, initiating_principal as principal from runs where id = ?',
    )
    .get(id);

it('L24 AC 17: "Always allow" of a phone runs once, and the rule waits for the desktop', async () => {
  const { t, phone, send } = await open();
  await t.load(RUN_FIXTURES.writeNeedsApproval.turns);
  const { runId = '' } = await send(t.client);
  const asks = await question(t, runId);
  expect(asks.options).toContain('always-allow');
  await phone.client.approvals.answer({ approvalId: asks.id, answer: 'always-allow' });
  expect(await t.terminalRun(runId)).toBe('completed');

  const rules = async () => (await t.client.guardrails.rules({})).items;
  const [rule] = await rules();
  if (!rule) throw new Error('no rule');
  expect(rule).toMatchObject({ status: 'pending_confirmation' });
  // It does not count until somebody at the desktop says so, and no phone can.
  await t.load(RUN_FIXTURES.writeNeedsApproval.turns);
  const second = (await send(t.client)).runId ?? '';
  const again = await question(t, second);
  expect(
    await refusal(phone.client.guardrails.confirmRule({ ruleId: rule.id, accept: true })),
  ).toMatchObject({ code: 'rpc.forbidden', messageRef: { params: { reason: 'local_only' } } });
  expect(await rules()).toMatchObject([{ status: 'pending_confirmation' }]);
  await t.client.guardrails.confirmRule({ ruleId: rule.id, accept: true });
  expect(await rules()).toMatchObject([{ id: rule.id, status: 'active' }]);
  await t.client.approvals.answer({ approvalId: again.id, answer: 'deny' });
});

it.each(['desktop', 'phone'])(
  'L24 AC 18: of two answers at the same time one counts (%s first)',
  async (first) => {
    const { t, phone, send } = await open();
    await t.load(RUN_FIXTURES.writeNeedsApproval.turns);
    const { runId = '' } = await send(t.client);
    const { id: approvalId } = await question(t, runId);
    const say = {
      desktop: () => t.client.approvals.answer({ approvalId, answer: 'deny' }),
      phone: () => phone.client.approvals.answer({ approvalId, answer: 'allow-once' }),
    };
    const order = first === 'desktop' ? (['desktop', 'phone'] as const) : (['phone', 'desktop'] as const); // prettier-ignore
    const answers = await Promise.allSettled(order.map((who) => say[who]()));
    const won = answers.findIndex(({ status }) => status === 'fulfilled');
    const lost = answers[1 - won];
    expect(answers.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(lost).toMatchObject({ reason: { code: 'approval.already_resolved' } });
    // The state of the question is the state of the one that won, for both.
    const winner = order[won];
    const state = {
      answer: winner === 'desktop' ? 'deny' : 'allow-once',
      answeredBy: winner === 'desktop' ? 'local-desktop' : `device:${phone.id}`,
      state: 'answered',
    };
    for (const who of [t.client, phone.client])
      expect(await who.approvals.get({ approvalId })).toMatchObject(state);
    await t.terminalRun(runId);
  },
);

/** No rule can say yes to this line before a person does: it asks in each mode (L09 §5.7.2). */
const opaque = turn([call('shell', { command: 'printf "touch no" | sh' })]);
const touch = [turn([call('shell', { command: 'touch two' })]), done];

it('L06 AC 66: a phone does not steer a run with more rights than it can give', async () => {
  const { t, phone, send } = await open('full-access');
  await t.load([opaque, done, ...touch]);
  const head = (await send(t.client)).runId ?? '';
  const asks = await question(t, head);
  expect(run(t, head)).toMatchObject({ mode: 'full-access', principal: 'local-desktop' });

  const queued = await send(phone.client, 'steer');
  expect(queued).toMatchObject({ disposition: 'queued_no_steer' });
  const next = queued.runId ?? '';
  // The same with a message that waits already.
  const { value } = await phone.client.runs.promote({ runId: next });
  expect(value).toMatchObject({ id: next, state: 'queued' });
  expect((await question(t, head)).id).toBe(asks.id);
  expect(run(t, next)).toMatchObject({ mode: 'auto-edit', principal: `device:${phone.id}` });

  await t.client.approvals.answer({ approvalId: asks.id, answer: 'deny' });
  const own = await question(t, next);
  expect(own.classes).toContain('execute');
  expect(
    t.db
      .prepare('select effective_mode, decision from guardrail_decisions where run_id = ?')
      .get(next),
  ).toEqual({ effective_mode: 'auto-edit', decision: 'ask' });
  await t.client.approvals.answer({ approvalId: own.id, answer: 'deny' });
  await t.terminalRun(next);
});

it.each(['steer', 'promote'])(
  'L06 AC 66: a phone joins a run that has no more rights than it (%s)',
  async (how) => {
    const { t, phone, send } = await open('auto-edit');
    await t.load([opaque, done]);
    const head = (await send(t.client)).runId ?? '';
    const asks = await question(t, head);
    if (how === 'steer')
      expect(await send(phone.client, 'steer')).toMatchObject({
        disposition: 'steered',
        runId: head,
      });
    else {
      const next = (await send(phone.client)).runId ?? '';
      await phone.client.runs.promote({ runId: next });
      expect(run(t, next)).toMatchObject({ status: 'cancelled' });
    }
    // The word of the person replaces the question, as at the desktop.
    await expect.poll(() => run(t, head), POLL).toMatchObject({ status: 'completed' });
    expect((await t.client.approvals.get({ approvalId: asks.id })).state).toBe('cancelled');
  },
);
