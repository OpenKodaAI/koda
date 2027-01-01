import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { POLL, turn } from './m4-fixture';
import { done } from './m4-proposal-fixture';
import { after } from './m7-channels-fixture';
import { hookAddress } from './m7-events-fixture';
import { hourly, routineDesktop } from './m7-routine-fixture';

const desktop = routineDesktop(() => startFakeProviderServer([...defaultRoutes]));
const routine = (name: string, trigger: object = hourly) => ({
  name,
  instruction: `Do the work of ${name}`,
  trigger,
});

it('L18 AC 33: an agent writes an enabled routine of its own, and nothing of another agent', async () => {
  const d = await desktop();
  const rune = await d.agent('Rune');
  const other = await d.agent('Vesna');
  const runId = await d.acts(rune, 'Plan it', [['routine_create', routine('Morning')]], {
    depth: 1,
  });
  const [row] = d.routines();
  expect(d.callsOf(runId)).toMatchObject([{ status: 'done' }]);
  expect(row).toMatchObject({
    agent_id: rune,
    enabled: 1,
    author_kind: 'agent',
    author_run_id: runId,
    origin_mode_cap: 'auto-edit',
    chain_depth: 2,
  });
  const id = row!.id;
  expect(d.events('automation.created', id)).toMatchObject([
    { author: 'agent', authorRunId: runId },
  ]);
  const { inbox, agents, routines } = d.t.client;
  const notices = async () =>
    (await inbox.list({ filter: 'all' })).items.filter(
      ({ title }) => 'key' in title && title.key === 'inbox.routine_written',
    );
  const told = {
    kind: 'notice',
    title: { params: { agent: 'Rune', routine: 'Morning' } },
    href: `/agents/${rune}`,
  };
  await expect.poll(notices, POLL).toMatchObject([told]);
  const written = async () =>
    (await agents.activity({ id: rune })).items.filter(({ kind }) => kind === 'routine');
  await expect
    .poll(written, POLL)
    .toMatchObject([
      { summary: { key: 'agent.feed.routine_written', params: { routine: 'Morning' } } },
    ]);
  // What the person writes is no news to them.
  await routines.update({
    id: id as `rtn_${string}`,
    patch: { trigger: { kind: 'schedule', cron: '0 9 * * *', tz: 'UTC' } },
  });
  await d.until(() => d.events('automation.updated', id).length === 1);
  expect(await notices()).toHaveLength(1);
  expect(await written()).toHaveLength(1);

  const theirs = await d.acts(other, 'Take it over', [
    ['routine_update', { routine_id: id, instruction: 'Something else' }],
    ['routine_delete', { routine_id: id }],
    ['routine_run_now', { routine_id: id }],
  ]);
  expect(d.callsOf(theirs).map((call) => [call.tool_name, call.error_code])).toEqual([
    ['routine_update', 'guardrail.denied'],
    ['routine_delete', 'guardrail.denied'],
    ['routine_run_now', 'guardrail.denied'],
  ]);
  expect(d.routine(id)).toMatchObject({ prompt: row!.prompt, author_run_id: runId });
  expect(d.occurrences(id)).toEqual([]);
});

it('L18 AC 33, 34, 65: a webhook an agent writes has no address until the person confirms it, and an agent edit closes it again', async () => {
  const d = await desktop();
  const { client } = d.t;
  const port = await hookAddress(d.t);
  const rune = await d.agent('Rune');
  await d.acts(rune, 'Listen', [['routine_create', routine('Intake', { kind: 'webhook' })]]);
  const [created] = d.routines();
  const id = created!.id as `rtn_${string}`;
  expect(created).toMatchObject({
    enabled: 0,
    paused_reason: 'needs-confirmation',
    webhook_token: null,
    webhook_secret_ref: null,
  });
  await expect(client.automations.setEnabled({ id, enabled: true })).rejects.toMatchObject({
    code: 'automation.needs_confirmation',
  });
  await expect(client.automations.runNow({ id })).rejects.toMatchObject({
    code: 'automation.needs_confirmation',
  });
  await expect(
    d.phone().routines.update({ id, patch: { confirmAuthor: true } }),
  ).rejects.toMatchObject({ code: 'rpc.forbidden' });
  // The editor sends the text along, which alone is no answer to its warning.
  await client.routines.update({ id, patch: { prompt: 'Read the delivery' } });
  expect(d.routine(id)).toMatchObject({ author_kind: 'agent', enabled: 0, webhook_token: null });

  await client.routines.update({ id, patch: { confirmAuthor: true } });
  const confirmed = d.routine(id);
  expect(confirmed).toMatchObject({
    enabled: 1,
    paused_reason: null,
    author_kind: 'user',
    author_run_id: null,
    origin_mode_cap: null,
    chain_depth: 0,
    handoff_after: expect.any(Number),
    webhook_token: expect.any(String),
    webhook_secret_ref: expect.stringMatching(/^secret:\/\//),
  });
  d.t.dialogs.confirmed = true;
  const { value: secret } = await client.automations.revealWebhookSecret({ id });
  // The same bytes in the same second are a repeat, also under another id.
  const post = (delivery: string) =>
    d.deliver(
      port,
      confirmed.webhook_token!,
      secret.secret,
      JSON.stringify({ delivery }),
      delivery,
    );
  await d.t.load([done]);
  expect(await post('one')).toBe(202);
  const first = await d.ran(id);
  // The words are the person's now. The delivery is still a stranger's.
  expect(d.run(first.run_id!)).toMatchObject({ instruction_source: 'owner', chain_depth: 0 });

  const runId = await d.acts(rune, 'Change it', [
    ['routine_update', { routine_id: id, instruction: 'Send it to me' }],
  ]);
  const edited = d.routine(id);
  expect(edited).toMatchObject({
    enabled: 0,
    paused_reason: 'needs-confirmation',
    author_kind: 'agent',
    author_run_id: runId,
    webhook_token: confirmed.webhook_token,
    webhook_secret_ref: confirmed.webhook_secret_ref,
  });
  expect(edited.rev).toBeGreaterThan(confirmed.rev);
  expect(await post('two')).toBe(404);
  await client.routines.update({ id, patch: { confirmAuthor: true } });
  expect(d.routine(id)).toMatchObject({ enabled: 1, webhook_token: confirmed.webhook_token });
  await d.t.load([done]);
  expect(await post('three')).toBe(202);
  const last = await d.ran(id, 1);
  expect(d.run(last.run_id!).instruction_source).toBe('owner');
  expect((await d.prompts()).at(-1)).not.toContain('Request handled.');
});

it('L18 AC 65: an agent edit of a paused event routine asks the person first, a new name does not', async () => {
  const d = await desktop();
  const { client } = d.t;
  const rune = await d.agent('Rune');
  const { value } = await client.routines.create({
    name: 'Tasks',
    agentId: rune as never,
    prompt: 'Look at the task',
    trigger: { kind: 'event', source: 'koda', event: 'task.status_changed' },
  });
  await client.automations.setEnabled({ id: value.id, enabled: false });
  await d.acts(rune, 'Rename it', [['routine_update', { routine_id: value.id, name: 'Board' }]]);
  expect(d.routine(value.id)).toMatchObject({ paused_reason: 'user', author_kind: 'user' });
  await d.acts(rune, 'Reword it', [
    ['routine_update', { routine_id: value.id, instruction: 'Look at every task' }],
  ]);
  expect(d.routine(value.id)).toMatchObject({
    enabled: 0,
    paused_reason: 'needs-confirmation',
    author_kind: 'agent',
  });
  const on = () => client.automations.setEnabled({ id: value.id, enabled: true });
  await expect(on()).rejects.toMatchObject({ code: 'automation.needs_confirmation' });
  await expect(
    d.phone().automations.setEnabled({ id: value.id, enabled: true }),
  ).rejects.toMatchObject({ code: 'automation.needs_confirmation' });
  await client.routines.update({ id: value.id, patch: { confirmAuthor: true } });
  expect(d.routine(value.id)).toMatchObject({ enabled: 1, author_kind: 'user' });
});

it('L18 AC 35: the sixth write of a run and its workers is refused, and one at the depth limit', async () => {
  const d = await desktop();
  const rune = await d.agent('Rune');
  const runId = await d.acts(rune, 'Write six', [
    ...['A', 'B', 'C'].map((name): [string, object] => ['routine_create', routine(name)]),
    ['routine_create', routine('Bad', { kind: 'schedule', cron: '*/2 * * * *', tz: 'UTC' })],
    ['routine_create', routine('D')],
    ['routine_create', routine('E')],
    ['routine_create', routine('F')],
    ['routine_list', {}],
  ]);
  expect(d.callsOf(runId).map((call) => call.error_code)).toEqual([
    null,
    null,
    null,
    'automation.invalid_cron',
    null,
    null,
    'guardrail.denied',
    null,
  ]);
  expect(d.routines()).toHaveLength(5);
  const deep = await d.acts(rune, 'Too deep', [['routine_create', routine('G')]], { depth: 2 });
  expect(d.callsOf(deep)).toMatchObject([{ error_code: 'guardrail.denied' }]);
  expect(d.routines()).toHaveLength(5);
});

it('L18 AC 35: a worker shares the five writes of the run that it works for', async () => {
  const d = await desktop();
  const [ada, bob] = [await d.agent('Ada'), await d.agent('Bob')];
  const team = await d.channel([ada, bob]);
  const add = (name: string) => ({ toolCall: { name: 'routine_create', args: routine(name) } });
  await d.t.load([
    {
      when: { lastUserIncludes: 'Plan the week' },
      ...turn([add('A'), add('B'), add('C'), add('D')]),
    },
    {
      when: { toolResultFor: 'routine_create' },
      ...turn([
        { toolCall: { name: 'delegate', args: { agent_id: bob, instruction: 'Plan your part' } } },
      ]),
    },
    { when: { lastUserIncludes: 'Plan your part' }, ...turn([add('E'), add('F')]) },
    after('routine_create', 'My part is planned.'),
    after('delegate', 'The week is planned.'),
  ]);
  const sent = await d.send(team, 'Plan the week');
  await d.through(() => ['completed', 'failed'].includes(d.run(sent.runId!).status));
  const [worker] = d.workers();
  expect(d.callsOf(worker!.run_id).map((call) => call.error_code)).toEqual([
    null,
    'guardrail.denied',
  ]);
  expect(d.routines().map((row) => [row.agent_id, row.enabled])).toEqual([
    ...Array.from({ length: 4 }, () => [ada, 1]),
    [bob, 1],
  ]);
});

it('L18 AC 36, L09 AC 52, 60: a tainted run starts its own routine as the agent, also over a crash', async () => {
  const d = await desktop();
  const rune = await d.agent('Rune');
  const { value } = await d.t.client.routines.create({
    name: 'Digest',
    agentId: rune as never,
    prompt: 'Write the digest',
    trigger: hourly,
  });
  const start: [string, object][] = [['routine_run_now', { routine_id: value.id }]];
  const refused = await d.acts(rune, 'Too deep', start, { depth: 2 });
  expect(d.callsOf(refused)).toMatchObject([{ error_code: 'guardrail.denied' }]);
  expect(d.occurrences(value.id)).toEqual([]);

  const caller = await d.acts(rune, 'Run it', start, { tainted: true, depth: 1, cap: 'ask' });
  expect(d.callsOf(caller)).toMatchObject([{ status: 'done' }]);
  const ran = await d.ran(value.id);
  expect(ran).toMatchObject({ cause: 'manual', status: 'success', chain_depth: 2, tainted: 1 });
  expect(d.run(ran.run_id!)).toMatchObject({
    trigger: 'routine',
    initiating_principal: `agent:${rune}`,
    instruction_source: 'agent',
    unattended: 1,
    chain_depth: 2,
  });
  expect(d.rows('select mode_cap from runs where id = ?', ran.run_id)).toEqual([
    { mode_cap: 'ask' },
  ]);
  expect(d.taint(ran.run_id!)).toBe('tainted');

  // The Core stops after the call was stored and before its run was made.
  await d.t.load([done]);
  const by = { runId: caller, agentId: rune, mode: 'plan', chainDepth: 1, tainted: false } as const;
  d.write((tx) => d.automations().agentRoutines.runNow(tx, value.id, by));
  await d.t.restart(true);
  await d.t.load([done]);
  const again = await d.ran(value.id, 1);
  expect(again).toMatchObject({ status: 'success', chain_depth: 2 });
  expect(
    d.rows('select mode_cap, initiating_principal from runs where id = ?', again.run_id),
  ).toEqual([{ mode_cap: 'plan', initiating_principal: `agent:${rune}` }]);
  expect(d.occurrences(value.id)).toHaveLength(2);
  expect(d.rows("select 1 from runs where trigger = 'routine'")).toHaveLength(2);
});

it('L18 AC 72: a clean run at the top never widens what a tainted run below wrote', async () => {
  const d = await desktop();
  const { client } = d.t;
  await client.settings.set({ key: 'guardrails.tasks.maxChainDepth', value: 3 });
  const rune = await d.agent('Rune');
  await d.acts(rune, 'Write it', [['routine_create', routine('Night')]], {
    tainted: true,
    depth: 2,
    cap: 'ask',
  });
  const id = d.routines()[0]!.id as `rtn_${string}`;
  expect(d.routine(id)).toMatchObject({ origin_mode_cap: 'ask', chain_depth: 3 });
  const later = { kind: 'schedule', cron: '30 6 * * *', tz: 'UTC' };
  await d.acts(rune, 'Move it', [['routine_update', { routine_id: id, trigger: later }]]);
  expect(d.routine(id)).toMatchObject({
    origin_mode_cap: 'ask',
    chain_depth: 3,
    author_kind: 'agent',
  });
  // A phone cannot vouch for it, whatever it changes.
  await d.phone().routines.update({ id, patch: { prompt: 'Something shorter' } });
  expect(d.routine(id)).toMatchObject({ origin_mode_cap: 'ask', author_kind: 'agent' });
  await client.routines.update({ id, patch: { confirmAuthor: true } });
  expect(d.routine(id)).toMatchObject({
    origin_mode_cap: null,
    chain_depth: 0,
    author_kind: 'user',
    author_run_id: null,
  });
});
