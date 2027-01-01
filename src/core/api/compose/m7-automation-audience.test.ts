import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { done } from './m4-proposal-fixture';
import { connectSubscription } from './m6-codex-client-fixture';
import { channelDesktop } from './m7-channels-fixture';
import { hookAddress } from './m7-events-fixture';
import { routineDesk, routineDesktop, type RoutineDesk } from './m7-routine-fixture';

/** Who may start an agent from outside (L18 §5.8, L10 §5.5.1). */

const server = () => startFakeProviderServer([...defaultRoutes]);
const agt = (id: string) => id as `agt_${string}`;

/** A webhook whose text is the request, and a stranger who calls it. */
async function desk(d: RoutineDesk, agentId: string) {
  const { t } = d;
  const { client } = t;
  const port = await hookAddress(t);
  const { value } = await client.automations.create({
    name: 'Desk',
    agentId: agt(agentId),
    prompt: 'Answer it',
    trigger: { kind: 'webhook', payloadIsRequest: true, overlap: 'queue' },
    destination: { kind: 'none', label: '' },
  });
  t.dialogs.confirmed = true;
  const { secret } = (await client.automations.revealWebhookSecret({ id: value.id })).value;
  const token = d.routine(value.id).webhook_token ?? '';
  const change = async (patch: object) => {
    const { rev } = await client.agents.get({ id: agt(agentId) });
    await client.agents.update({ id: agt(agentId), rev, patch });
  };
  return {
    id: value.id,
    change,
    deliver: (delivery: string) =>
      d.deliver(port, token, secret, JSON.stringify({ ask: 'Boats?', delivery }), delivery),
    skips: () =>
      d
        .rows<{ payload: string }>(
          "select payload from events where name = 'automation.run_skipped' order by seq",
        )
        .map(({ payload }) => JSON.parse(payload) as Record<string, unknown>),
    items: async () =>
      (await client.inbox.list({ filter: 'all' })).items.filter(
        ({ variant }) => variant === 'external-runtime',
      ),
  };
}

it('L18 AC 81: an outside instruction starts nothing on an only-me agent, also from a test', async () => {
  const d = await routineDesktop(server)();
  const x = await desk(d, await d.agent('Rune'));
  const runs = () => d.rows("select id from runs where instruction_source = 'external'");
  const refused = { status: 'skipped', skip_reason: 'audience', run_id: null };

  expect(await x.deliver('d1')).toBe(202);
  expect(await d.ran(x.id)).toMatchObject(refused);
  await d.t.client.automations.test({ id: x.id });
  expect(await d.ran(x.id, 1)).toMatchObject(refused);
  expect(x.skips()).toHaveLength(2);
  for (const skip of x.skips()) {
    expect(skip).toMatchObject({ automationId: x.id, reason: 'audience' });
    expect(skip).not.toHaveProperty('runtime');
  }
  expect(await x.items()).toEqual([]);

  await x.change({ permissions: { audience: 'anyone' } });
  await d.t.load([done]);
  await x.deliver('d2');
  expect(await d.ran(x.id, 2)).toMatchObject({ status: 'success' });
  expect(runs()).toHaveLength(1);

  // The person closes it again after the webhook was taken and before its run starts.
  await d.t.load([{ ...done, delayMs: 60_000 }]);
  expect(await x.deliver('d3')).toBe(202);
  await d.until(() => runs().length === 2);
  expect(await x.deliver('d4')).toBe(202);
  expect(d.occurrences(x.id)[4]).toMatchObject({ status: 'queued' });
  await x.change({ permissions: { audience: 'only-me' } });
  // The wait of the model begins when its request arrives, which can be later than this line.
  await d.until(() => {
    d.t.clock.advance(5_000);
    return d.occurrences(x.id)[3]?.status === 'success';
  });
  expect(await d.ran(x.id, 4)).toMatchObject(refused);
  expect(runs()).toHaveLength(2);

  // A row that nobody signed opens nothing.
  d.t.db.prepare("update agents set perm_audience = 'anyone'").run();
  await x.deliver('d5');
  expect(await d.ran(x.id, 5)).toMatchObject(refused);
});

it.skipIf(process.platform === 'win32')(
  'L18 AC 81: a runtime that nobody allowed for outsiders is named, and works once it is allowed',
  { timeout: 60_000 },
  async () => {
    const d = await routineDesk(() =>
      channelDesktop(async () => (await connectSubscription('codex', server)).app),
    );
    const [agent] = d.rows<{ id: string }>('select id from agents');
    const x = await desk(d, agent?.id ?? '');
    await x.change({ permissions: { audience: 'anyone' } });

    expect(await x.deliver('d1')).toBe(202);
    expect(await d.ran(x.id)).toMatchObject({
      status: 'skipped',
      skip_reason: 'audience',
      run_id: null,
    });
    expect(x.skips()).toMatchObject([{ reason: 'audience', runtime: 'codex', target: 'local' }]);
    await d.until(async () => (await x.items()).length === 1);
    expect(await x.items()).toMatchObject([
      { agentId: agent?.id, count: 1, href: `/agents/${agent?.id ?? ''}?dialog=audience` },
    ]);

    const { external } = await d.t.client.guardrails.enforcement({ agentId: agt(agent?.id ?? '') });
    const missing = external.unenforced.map(({ guardrail, level }) => ({
      key: guardrail,
      letter: level,
    }));
    expect(missing).toContainEqual({ key: 'scope', letter: 'N' });
    await x.change({
      externalRuntimeAcks: [{ runtime: 'codex', targetKey: 'local', rows: missing }],
    });
    await x.deliver('d2');
    expect(await d.ran(x.id, 1)).toMatchObject({ status: 'success' });
    expect(d.rows("select id from runs where instruction_source = 'external'")).toHaveLength(1);
  },
);
