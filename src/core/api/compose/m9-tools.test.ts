import { afterAll, expect, it, vi } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { POLL, sessionCores, type SessionCore } from './m9-session-fixture';
import { agentOf, calls, ended, placeBrowser, type Call } from './m9-tools-fixture';

/** The `computer` tool in a composed Core, with a screen and a driver that only remember. */
const { sessionCore, close } = sessionCores(() => startFakeProviderServer([...defaultRoutes]));
afterAll(close);

const use = (args: object): Call => ({ name: 'computer', args });
const screenshot = use({ action: 'screenshot' });
const click = (x = 100) => use({ action: 'click', coordinate: [x, 100] });

async function world(mode?: 'full-access') {
  const t = await sessionCore();
  // The tools of a page are there on a machine without a browser, too.
  placeBrowser(t);
  const agent = await agentOf(t, mode);
  return { t, agent, ...answers(t) };
}

function answers(t: SessionCore) {
  const next = () => t.drive(t.question());
  return {
    next,
    async answer(value: 'allow-once' | 'allow-session' | 'deny') {
      const question = await next();
      await t.client.approvals.answer({
        approvalId: question.id,
        answer: value,
        clickAt: t.clock.now(),
      });
      return question;
    },
  };
}
const clicks = (t: SessionCore) => t.desk.inputs().filter(({ op }) => op === 'click').length;

it('L08 AC 45: browser_open has no profile, and a picture of the screen taints the session', async () => {
  const { t, agent, answer } = await world();
  const runId = await agent.run([
    { name: 'browser_open', args: { url: 'https://shop.test/', profile: 'shared' } },
    screenshot,
  ]);
  await answer('allow-once');
  expect(await ended(t, runId)).toBe('completed');
  expect(calls(t, runId)).toMatchObject([
    { tool_name: 'browser_open', error_code: 'tool.invalid_input' },
    { tool_name: 'computer', status: 'done' },
  ]);
  const taint = t.row<{ state: string; sources: string }>(
    'SELECT state, sources FROM session_taint WHERE session_id = (SELECT session_id FROM runs WHERE id = ?)',
    runId,
  );
  expect(taint?.state).toBe('tainted');
  expect(taint?.sources).toMatch(/computer:cus_/);
  // Its picture waits for a model that takes one (L07 AC 3).
  expect(
    t.row<{ mime: string }>(
      `SELECT b.mime FROM tool_result_images i JOIN tool_calls c ON c.step_id = i.step_id
         JOIN blobs b ON b.id = i.blob_id WHERE c.run_id = ?`,
      runId,
    )?.mime,
  ).toMatch(/^image\/(?:png|jpeg)$/);
});

it('L23 AC 33: no tool of a page lets the model choose a profile', async () => {
  const { t, agent } = await world();
  const runId = await agent.run([
    { name: 'browser_open', args: { url: 'https://shop.test/', profile: 'shared' } },
  ]);
  await ended(t, runId);
  expect(calls(t, runId)).toMatchObject([{ error_code: 'tool.invalid_input' }]);
  const { calls: sent } = await t.client.test.fakeModel.calls({ connectionId: agent.connectionId });
  const tools = JSON.stringify(sent[0]).match(/"name":"browser_\w+"/g) ?? [];
  expect(tools.length).toBeGreaterThan(10);
  expect(JSON.stringify(sent[0])).not.toMatch(/"profile"/);
  expect(t.computer.sessions.live()).toEqual([]);
});

it(
  'L23 AC 40: a chord of the system asks every time and offers no answer for the session',
  { timeout: 60_000 },
  async () => {
    const { t, agent, answer } = await world('full-access');
    const chord = use({ action: 'key', keys: 'alt+F4' });
    const runId = await agent.run([
      screenshot,
      use({ action: 'key', keys: 'ctrl+s' }),
      chord,
      chord,
    ]);
    await answer('allow-once');
    expect(await answer('allow-session')).toMatchObject({
      options: ['allow-once', 'allow-session', 'deny'],
    });
    for (let n = 0; n < 2; n += 1) {
      const question = await t.drive(t.question());
      expect(question).toMatchObject({ target: 'key alt+F4', options: ['allow-once', 'deny'] });
      // An answer that was not offered is refused, also when a client sends it.
      await expect(
        t.client.approvals.answer({
          approvalId: question.id,
          answer: 'allow-session',
          clickAt: t.clock.now(),
        }),
      ).rejects.toMatchObject({ code: 'approval.invalid_answer' });
      await t.client.approvals.answer({
        approvalId: question.id,
        answer: 'allow-once',
        clickAt: t.clock.now(),
      });
      await vi.waitFor(() => {
        t.clock.advance(20);
        expect(t.desk.inputs().filter(({ op }) => op === 'key')).toHaveLength(2 + n);
      }, POLL);
    }
    expect(await ended(t, runId)).toBe('completed');
  },
);

it(
  'L23 §5.5: the answer for the session ends with the session, and no rule keeps it',
  { timeout: 60_000 },
  async () => {
    const { t, agent, answer } = await world();
    const rules = () => t.row<{ n: number }>('SELECT count(*) AS n FROM guardrail_rules')?.n;
    const before = rules();
    const runId = await agent.run([
      screenshot,
      click(),
      click(200),
      use({ action: 'wait', seconds: 30 }),
    ]);
    await answer('allow-once');
    await answer('allow-session');
    await t.drive(
      vi.waitFor(() => {
        if (clicks(t) < 2) throw new Error('not yet');
      }, POLL),
    );
    const [live] = t.computer.sessions.live({ runId });
    if (!live) throw new Error('no session');
    expect(
      t.row<{ grants: string }>('SELECT grants FROM computer_sessions WHERE id = ?', live.id)
        ?.grants,
    ).toContain('pointer');
    await t.client.guardrails.engageKillSwitch({});
    await t.drive(
      vi.waitFor(() => {
        if (t.computer.sessions.live().length > 0) throw new Error('lives');
      }, POLL),
    );
    // The kill switch holds the run. The person ends it.
    await t.client.runs.stop({ runId });
    await ended(t, runId);
    expect(rules()).toBe(before);
    await t.client.guardrails.releaseKillSwitch({ confirm: true });
    const next = await agent.run([screenshot, click()], 'again');
    // The start asks again, and so does the first click.
    await answer('allow-once');
    const question = await answer('deny');
    expect(question).toMatchObject({ runId: next, target: 'click 100 100' });
    // The conversation saw the screen of another session, so each action asks for itself.
    expect(question.options).toEqual(['allow-once', 'deny']);
    await ended(t, next);
    expect(clicks(t)).toBe(2);
  },
);

it('L23 §5.9: text with a reference of the vault is not typed, and an unseen screen is not touched', async () => {
  const { t, agent, answer } = await world();
  const typed = 'secret://sec_01JM0CK0000000000000000001';
  const runId = await agent.run([click(), use({ action: 'type', text: typed })]);
  await answer('allow-once');
  await ended(t, runId);
  expect(calls(t, runId)).toMatchObject([
    { status: 'done' },
    { error_code: 'tool.secret_ref_not_accepted' },
  ]);
  expect(t.desk.inputs()).toEqual([]);
  expect(await agent.sent()).toContain('click was not done, because you had not seen the screen');
});
