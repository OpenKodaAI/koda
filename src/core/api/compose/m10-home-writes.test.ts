import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { calls, homeOf, type Pair } from './m10-home-fixture';
import { mirrorPair, said } from './m10-mirror-fixture';

/** What a run on a host makes at its desktop, and what the host then works with (L24b §5.19). */

const TIME = { timeout: 60_000 };
const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));
const skill = (instructions: string) => ({
  ...{ name: 'paint-door', title: 'Paint', description: 'How to paint a door' },
  instructions,
});

const last = (h: Pair, conversationId: string) =>
  homeOf(h).one<{ id: string }>(
    `select r.id from runs r join sessions s on s.id = r.session_id
      where s.conversation_id = ? order by r.rowid desc limit 1`,
    conversationId,
  ).id;

/** Yes to the one thing that waits. */
async function allow(h: Pair) {
  const [asked] = homeOf(h)
    .approvals()
    .filter(({ state }) => state === 'pending');
  await h.t.client.approvals.answer({
    approvalId: asked!.id as `apr_${string}`,
    answer: 'allow-once',
  });
}

describe.skipIf(process.platform === 'win32')('what a run on a host makes at home', TIME, () => {
  it('L24b AC 55: a skill is asked about, and the next bundle has the new version', async () => {
    const h = await pair({ writes: true });
    const home = homeOf(h);
    await h.load([calls(['create_skill', skill('Take a brush.')]), said('Asked')]);
    const conversationId = await h.talk();
    await h.ask(conversationId, 'Write it down');
    expect(home.approvals()).toMatchObject([{ kind: 'skill.write', state: 'pending' }]);
    await allow(h);
    await h.until(() => home.kept()[0]?.outcome).toBe('applied');
    expect(home.all('select agent_id, state, current_version from skills')).toEqual([
      { agent_id: h.agentId, state: 'active', current_version: 1 },
    ]);

    // The next version is read there as it was allowed here, and nobody asks for it again.
    const reads = async () => {
      await h.load([calls(['load_skill', { name: 'paint-door' }]), said('Read')]);
      await h.ask(conversationId, 'Paint it');
      return home.results(last(h, conversationId)).map(({ status, text }) => [status, text]);
    };
    expect(await reads()).toEqual([['done', expect.stringContaining('Take a brush.')]]);
    await h.load([
      calls([
        'revise_skill',
        { name: 'paint-door', note: 'Faster', instructions: 'Take a roller.' },
      ]),
      said('Asked'),
    ]);
    await h.ask(conversationId, 'Do better');
    expect(await reads()).toEqual([['done', expect.stringContaining('Take a brush.')]]);
    await allow(h);
    await h
      .until(() => home.all('select current_version from skills'))
      .toEqual([{ current_version: 2 }]);
    expect(await reads()).toEqual([['done', expect.stringContaining('Take a roller.')]]);
    expect(home.kept().map(({ service }) => service)).toEqual(['create_skill', 'revise_skill']);
  });

  it('L24b AC 55: a routine is of an agent, one step deeper than its run, and paused when others can start it', async () => {
    const h = await pair({ writes: true });
    const home = homeOf(h);
    const made = (name: string, trigger: object) =>
      ['routine_create', { name, instruction: 'Look at the door.', trigger }] as [string, object];
    await h.load([
      calls(
        made('Hook', { kind: 'webhook' }),
        made('Morning', { kind: 'schedule', cron: '0 9 * * *', tz: 'UTC' }),
      ),
      said('Made'),
    ]);
    const { runId } = await home.starts('Look every day');
    await h.until(() => h.run(runId)?.status).toBe('completed');
    // Everything of a host is tainted, so a person says yes to each, here when its run is over.
    expect(home.kept()).toMatchObject([{ outcome: 'needs_user' }, { outcome: 'needs_user' }]);
    expect(home.all('select 1 from automations')).toEqual([]);
    const hostId = h.p.id as `hst_${string}`;
    for (const { call_id: callId } of home.kept())
      await h.t.client.hosts.resolveDeferred({ hostId, callId, action: 'apply' });
    const mine = { author_kind: 'agent', author_run_id: runId, agent_id: h.agentId };
    expect(home.all('select * from automations')).toMatchObject([
      { ...mine, name: 'Hook', chain_depth: 1, enabled: 0, paused_reason: 'needs-confirmation' },
      { ...mine, name: 'Morning', chain_depth: 1, enabled: 1 },
    ]);
  });

  it('L24b §5.19: /remember in a session of a host is a memory of the desktop', async () => {
    const h = await pair({ writes: true });
    const home = homeOf(h);
    await h.load([said('Kept')]);
    const conversationId = await h.talk();
    await h.ask(conversationId, '/remember The door is green.');
    // The host says what was typed, so the person is asked. The host itself has no memories.
    expect(home.memories()).toMatchObject([{ title: 'The door is green.', status: 'pending' }]);
    expect(home.onHost('select 1 from memories')).toEqual([]);
    await allow(h);
    expect(home.memories()).toMatchObject([{ agent_id: h.agentId, status: 'active' }]);
  });
});
