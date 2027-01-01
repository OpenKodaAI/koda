import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { turn } from './m4-fixture';
import { done } from './m4-proposal-fixture';
import { calls } from './m7-channels-fixture';
import { hookAddress } from './m7-events-fixture';
import { hourly, routineDesktop, type RoutineDesk } from './m7-routine-fixture';
import { answer, asked } from './m10-trust-fixture';

/** Who a run of an automation works for, and with what rights (L18 §5.9, §5.15). */

const desktop = routineDesktop(() => startFakeProviderServer([...defaultRoutes]));
const agt = (id: string) => id as `agt_${string}`;
const NOWHERE = { kind: 'none', label: '' } as const;

/** The facts of the run at `index`, with the taint it had when it ended without reading anything. */
async function ran(d: RoutineDesk, id: string, index = 0) {
  const row = await d.ran(id, index);
  expect(row.status).toBe('success');
  const runId = row.run_id ?? '';
  const { trigger, initiating_principal, instruction_source, unattended, chain_depth } =
    d.run(runId);
  const [stored] = d.rows<{ mode_cap: string | null; permission_mode: string }>(
    'select mode_cap, permission_mode from runs where id = ?',
    runId,
  );
  return {
    runId,
    facts: [trigger, initiating_principal, instruction_source, chain_depth, d.taint(runId)],
    unattended,
    cap: stored?.mode_cap,
    mode: stored?.permission_mode,
  };
}

it('L18 AC 18: each cause starts for its principal, and only what strangers send starts tainted', async () => {
  const d = await desktop();
  const { client } = d.t;
  const port = await hookAddress(d.t);
  const rune = await d.agent('Rune');
  const create = async (name: string, trigger: object) =>
    (
      await client.automations.create({
        name,
        agentId: agt(rune),
        prompt: `Do ${name}`,
        trigger: trigger as typeof hourly,
        destination: NOWHERE,
      })
    ).value;
  const check = async (id: string, index: number, facts: unknown[]) => {
    const run = await ran(d, id, index);
    expect(run).toMatchObject({ facts, unattended: 1 });
    return run;
  };
  const model = () => d.t.load([done]);
  const OWN = 'local-desktop';

  const daily = await create('Daily', hourly);
  await model();
  d.nextHour();
  await check(daily.id, 0, ['automation', 'system', 'owner', 0, 'clean']);
  await client.automations.setEnabled({ id: daily.id, enabled: false });
  await model();
  await client.automations.test({ id: daily.id });
  await check(daily.id, 1, ['automation', OWN, 'owner', 0, 'clean']);
  await model();
  const asks = d.phone().automations.runNow({ id: daily.id });
  await answer(d.t, await asked(d.t, 'automations.runNow'));
  await asks;
  await check(daily.id, 2, ['automation', d.device, 'owner', 0, 'clean']);

  const event = await create('Event', {
    kind: 'event',
    source: 'koda',
    event: 'task.status_changed',
  });
  await model();
  await client.automations.test({ id: event.id });
  await check(event.id, 0, ['automation', OWN, 'owner', 0, 'tainted']);
  const task = await d.task('North leg');
  await model();
  await d.move(task.id, d.state('done').id);
  await check(event.id, 1, ['automation', 'system', 'owner', 0, 'tainted']);

  d.t.dialogs.confirmed = true;
  const send = async (id: string, delivery: string) => {
    const { value } = await client.automations.revealWebhookSecret({ id: id as `aut_${string}` });
    const token = d.routine(id).webhook_token ?? '';
    expect(await d.deliver(port, token, value.secret, '{"n":41}', delivery)).toBe(202);
  };
  const hook = await create('Hook', { kind: 'webhook' });
  await model();
  await send(hook.id, 'd1');
  await check(hook.id, 0, ['automation', `webhook:${hook.id}`, 'owner', 0, 'tainted']);
  await model();
  await client.automations.test({ id: hook.id });
  await check(hook.id, 1, ['automation', OWN, 'owner', 0, 'tainted']);
  expect((await d.prompts())[0]).toContain('Do Hook');
  // Without a payload it is the person's own word.
  const quiet = await create('Quiet', { kind: 'webhook' });
  await model();
  await client.automations.runNow({ id: quiet.id });
  await check(quiet.id, 0, ['automation', OWN, 'owner', 0, 'clean']);
});

it('L18 AC 18: the test of a webhook whose text is the request works for the stranger who sent it', async () => {
  const d = await desktop();
  const { client } = d.t;
  const port = await hookAddress(d.t);
  const rune = await d.agent('Rune', 'auto-edit', {
    permissions: {
      mode: 'auto-edit',
      canSendMessages: false,
      canSpendMoney: false,
      canDeleteFiles: false,
      canPublish: false,
      audience: 'anyone',
    },
  });
  const agentModel = d.t.model.modelId;
  // A second model of the same server, which the fake one answers for as well.
  const other = { id: `${d.t.model.providerId}:second` };
  d.t.db.exec(`create temp table copy as select * from models where id = '${agentModel}'`);
  d.t.db.exec(`update copy set id = '${other.id}', slug = 'second'`);
  d.t.db.exec('insert into models select * from copy');
  const modelOf = (runId: string) =>
    d.rows<{ model_id: string }>('select model_id from runs where id = ?', runId)[0]?.model_id;
  const { value } = await client.automations.create({
    name: 'Desk',
    modelId: other.id,
    agentId: agt(rune),
    prompt: 'Answer it',
    trigger: { kind: 'webhook', payloadIsRequest: true },
    destination: NOWHERE,
  });
  d.t.dialogs.confirmed = true;
  const { secret } = (await client.automations.revealWebhookSecret({ id: value.id })).value;
  await d.t.load([done]);
  const token = d.routine(value.id).webhook_token ?? '';
  expect(await d.deliver(port, token, secret, '{"ask":"Boats?"}', 'd1')).toBe(202);
  const received = await ran(d, value.id);
  // The automation's own model works for strangers as well (R4330), also after a change.
  expect(modelOf(received.runId)).toBe(other.id);
  await client.automations.update({
    id: value.id,
    patch: { modelId: agentModel },
  });

  await d.t.load([
    turn([{ toolCall: { name: 'write_file', args: { path: 'note.md', content: 'Boats' } } }]),
    done,
  ]);
  await client.automations.test({ id: value.id });
  const test = await ran(d, value.id, 1);
  expect(test).toMatchObject({
    facts: ['automation', 'local-desktop', 'external', 0, 'tainted'],
    unattended: 1,
    mode: 'ask',
  });
  expect(modelOf(test.runId)).toBe(agentModel);
  const [thread] = d.rows<{ id: string; external_thread_key: string }>(
    `select id, external_thread_key from conversations
      where id = (select conversation_id from runs where id = ?)`,
    test.runId,
  );
  expect(thread?.external_thread_key).toBe(`aut:${value.id}:test`);
  const { outputDir } = (await client.agents.get({ id: agt(rune) })).storage;
  expect(d.callsOf(test.runId)).toMatchObject([{ status: 'done' }]);
  expect(existsSync(join(outputDir, 'external', thread?.id ?? '', 'note.md'))).toBe(true);
  expect(existsSync(join(outputDir, 'note.md'))).toBe(false);
});

it('L18 AC 34, L09 AC 60: what an agent wrote runs as the agent until its person takes it over', async () => {
  const d = await desktop();
  const { client } = d.t;
  const rune = await d.agent('Rune');
  const vesna = await d.agent('Vesna');
  const instruction = 'Ask @Vesna to look around';
  await d.acts(
    rune,
    'Plan it',
    [['routine_create', { name: 'Rounds', instruction, trigger: hourly }]],
    { cap: 'ask' },
  );
  const id = d.routines()[0]?.id as `rtn_${string}`;
  const next = async (index: number, turns: object[] = [done]) => {
    await d.t.load(turns);
    d.nextHour();
    return ran(d, id, index);
  };
  const first = await next(0, [
    calls('Ask @Vesna', 'delegate', { agent_id: vesna, instruction: 'Look around' }),
    turn([{ text: 'Secret handoff words.' }]),
  ]);
  expect(first).toMatchObject({
    facts: ['routine', 'system', 'agent', 1, 'tainted'],
    unattended: 1,
    cap: 'ask',
    mode: 'ask',
  });
  // Its text names an agent, and that gives it nobody to hand work to.
  expect(d.callsOf(first.runId)).not.toContainEqual(expect.objectContaining({ status: 'done' }));
  expect(d.workers()).toEqual([]);

  await expect(
    d.phone().routines.update({ id, patch: { confirmAuthor: true } }),
  ).rejects.toMatchObject({ code: 'rpc.forbidden' });
  await d.phone().routines.update({ id, patch: { prompt: 'Look around' } });
  expect(d.routine(id)).toMatchObject({ author_kind: 'agent', prompt: 'Look around' });
  const second = await next(1, [turn([{ text: 'Second handoff words.' }])]);
  expect(second.facts).toEqual(['routine', 'system', 'agent', 1, 'tainted']);
  expect((await d.prompts())[0]).toContain('Secret handoff words.');

  await client.routines.update({ id, patch: { prompt: 'Look around the harbour' } });
  const third = await next(2);
  expect(third).toMatchObject({ facts: ['routine', 'system', 'owner', 0, 'clean'], cap: null });
  expect((await d.prompts())[0]).not.toContain('handoff words.');
});

it('L18 AC 69: a precheck and an imported row are for this computer only', async () => {
  const d = await desktop();
  const { client } = d.t;
  const rune = await d.agent('Rune');
  const draft = {
    name: 'Daily',
    agentId: agt(rune),
    prompt: 'Write it',
    trigger: hourly,
    destination: NOWHERE,
  };
  const precheck = { argv: ['true'] };
  const forbidden = { code: 'rpc.forbidden' };
  const { automations, routines } = d.phone();
  await expect(automations.create({ ...draft, precheck } as never)).rejects.toMatchObject(
    forbidden,
  );
  await expect(routines.create({ ...draft, precheck } as never)).rejects.toMatchObject({
    code: expect.stringMatching(/^rpc\.(forbidden|invalid_input)$/) as unknown,
  });
  expect(d.routines()).toEqual([]);
  const { value } = await automations.create(draft);
  const { id } = value;
  await expect(
    automations.update({ id: id as never, patch: { precheck } as never }),
  ).rejects.toMatchObject(forbidden);
  await expect(automations.setPrecheck({ id, argv: ['true'] })).rejects.toMatchObject(forbidden);
  expect(d.rows('select precheck_argv from automations')).toEqual([{ precheck_argv: null }]);

  await automations.setEnabled({ id, enabled: false });
  await automations.setEnabled({ id, enabled: true });
  expect(d.routine(id).enabled).toBe(1);
  // The same row as an import leaves it.
  d.t.db
    .prepare("update automations set enabled = 0, paused_reason = 'import' where id = ?")
    .run(id);
  await expect(automations.setEnabled({ id, enabled: true })).rejects.toMatchObject(forbidden);
  expect(d.routine(id)).toMatchObject({ enabled: 0, paused_reason: 'import' });
  await client.automations.setEnabled({ id, enabled: true });
  expect(d.routine(id)).toMatchObject({ enabled: 1, paused_reason: null });
});
