import { setTimeout as sleep } from 'node:timers/promises';
import { expect, it, onTestFinished } from 'vitest';
import {
  ANTHROPIC_LIST,
  defaultRoutes,
  startFakeProviderServer,
} from '../../../../test/fake-provider-http';
import { createBrowser, startPushServer } from '../../../../test/fixtures/m10-push-server';
import { RUN_FIXTURES } from '../../../../test/fixtures/runs';
import { fakeHostBridge } from '../testing';
import { tableForm } from '../../../../test/fixtures/agent-validation-table';
import { desktopFixture, type Desktop } from './m4-fixture';
import { done } from './m4-proposal-fixture';
import { POLL, remoteOf } from './m10-remote-fixture';
import { EVERY, answer, asked, refusal, trusted } from './m10-trust-fixture';

/** What waits for the person reaches the phone (L25 §5.11), counted where the pushes arrive. */

const MINUTE = 60_000;
type Minutes = number | null;

const SLUG = 'claude-haiku-5-5';
const cloudModels = (req: { path: string }) =>
  req.path.startsWith('/v1/models')
    ? {
        status: 200,
        json: {
          ...ANTHROPIC_LIST,
          data: ANTHROPIC_LIST.data.map((row) => ({ ...row, id: SLUG })),
          first_id: SLUG,
          last_id: SLUG,
        },
      }
    : undefined;

/** A model that costs money: a local one has no budget. */
async function cloud(t: Desktop) {
  const { providers } = t.client;
  const connection = (await providers.list({})).find(({ brand }) => brand === 'anthropic');
  if (!connection) throw new Error('no connection');
  await providers.setPriceOverride({
    catalogueKey: `anthropic/${SLUG}`,
    rule: { currency: 'USD', base: { input: 2_000_000, output: 7_000_000 } },
  });
  const { value: credential } = await providers.addCredential({
    connectionId: connection.id,
    kind: 'api-key',
    label: 'Loopback',
    secretFormId: await t.providerForm(),
  });
  const modelId = `${connection.id}:${SLUG}`;
  expect((await providers.test({ credentialId: credential.id })).value).toMatchObject({ ok: true });
  await providers.syncModels({ connectionId: connection.id });
  await providers.setModelEnabled({ modelId, enabled: true });
  return { modelId, providerId: connection.id };
}

async function open(
  after: Minutes,
  { idle = true, quiet = false } = {},
  routes: typeof defaultRoutes = [],
) {
  const server = await startPushServer();
  onTestFinished(() => server.close());
  const bridge = fakeHostBridge({
    'vault.anchorRead': () => ({ unsupported: true }),
    'notify.show': () => ({ ok: true }),
    'notify.withdraw': () => ({ ok: true }),
    'os.setBadge': () => ({ ok: true }),
  });
  let sent = 0;
  const resolver = (host: string) => {
    sent += 1;
    return server.network.resolver(host);
  };
  const t = await desktopFixture(
    () => startFakeProviderServer([...routes, ...defaultRoutes]),
    undefined,
    undefined,
    undefined,
    () => ({ outside: () => ({ hostBridge: bridge, network: { ...server.network, resolver } }) }),
  )();
  const remote = await remoteOf(t);
  const phone = await remote.device(EVERY);
  const browser = createBrowser('phone');
  await phone.client.remote.push.subscribe(browser.subscription);
  const { client } = t;
  await client.settings.set({ key: 'notifications.escalateAfterMinutes', value: after } as never);
  if (quiet)
    await client.settings.set({
      key: 'notifications.doNotDisturb',
      value: { enabled: true, from: '00:00', to: '00:00' },
    } as never);
  const present = () =>
    client.notifications.setPresence({
      windowId: 'w1',
      focused: true,
      visibleRoute: '/',
      lastInputAt: new Date(t.clock.now()).toISOString(),
    });
  if (!idle) await present();

  /** A question of an agent, which holds its run. */
  async function question(name = 'Rune') {
    const { conversationId } = await t.chat(name);
    await t.load(RUN_FIXTURES.writeNeedsApproval.turns);
    const { value } = await client.sessions.send({ conversationId, text: 'Write it', uploadIds: [], delivery: 'queue' }); // prettier-ignore
    await t.waitForRun(value.runId ?? '', 'waiting_approval');
    await expect.poll(async () => (await client.needsYou.count({})).count, POLL).toBeGreaterThan(0);
    return value.runId ?? '';
  }
  const told = t.db.prepare("select count(*) from events where name = 'remote.push_sent'").pluck();
  const before = sent - Number(told.get());
  /** Time goes on, and what it starts reaches the push server. */
  async function pass(ms: number) {
    // The push server has a push before Koda has its answer.
    await expect.poll(() => told.get(), { ...POLL, interval: 5 }).toBe(sent - before);
    for (let left = ms; left > 0; left -= 20_000) {
      t.clock.advance(Math.min(left, 20_000));
      await sleep(5);
      // A push has a time limit of its own on this clock, so its end comes first.
      await expect.poll(() => told.get(), { ...POLL, interval: 5 }).toBe(sent - before);
    }
  }
  const pushes = () =>
    server.pushed.map(({ body }) => JSON.parse(browser.open(body).toString()) as object);
  const shown = () => bridge.calls.filter(({ method }) => method === 'notify.show');
  return { t, remote, phone, pushes, question, pass, present, shown };
}

it('L25 AC 24: with 0 a phone hears at once of what waits', async () => {
  const x = await open(0);
  await x.question();
  await expect.poll(x.pushes, POLL).toHaveLength(1);
  const [item] = (await x.t.client.inbox.list({ filter: 'needs-you' })).items;
  expect(x.pushes()).toEqual([
    {
      itemId: item?.id,
      titleKey: expect.stringMatching(/^inbox\./),
      titleParams: { agent: 'Rune' },
      href: item?.href,
    },
  ]);
  await x.pass(10 * MINUTE);
  expect(x.pushes()).toHaveLength(1);
  expect(
    x.t.db.prepare("select target, state from notification_log where target <> 'os'").all(),
  ).toEqual([{ target: `device:${x.phone.id}`, state: 'escalated' }]);
});

it('L25 AC 24: with 3 it hears after three minutes, and once', async () => {
  const x = await open(3);
  await x.question();
  await x.pass(3 * MINUTE - 20_000);
  expect(x.pushes()).toEqual([]);
  await x.pass(MINUTE);
  await expect.poll(x.pushes, POLL).toHaveLength(1);
  await x.pass(10 * MINUTE);
  expect(x.pushes()).toHaveLength(1);
});

it.each([
  ['"never"', null, {}],
  ['the quiet hours', 0, { quiet: true }],
] as const)('L25 AC 24: with %s it hears nothing', async (_what, after, more) => {
  const x = await open(after, more);
  await x.question();
  await x.pass(5 * MINUTE);
  expect(x.pushes()).toEqual([]);
});

it('L25 AC 24: it hears nothing while the person is at the desktop, and when they left', async () => {
  const x = await open(0, { idle: false });
  await x.question();
  await x.pass(30_000);
  expect(x.pushes()).toEqual([]);
  await x.pass(2 * MINUTE);
  await expect.poll(x.pushes, POLL).toHaveLength(1);
});

it('L25 AC 25: a phone sees a question for the desktop without buttons, and cannot answer it', async () => {
  const x = await open(null);
  const { t, phone } = x;
  const { value } = await t.client.workflow.addLabel({ name: 'later', hue: 1 });
  const label = value.labels.find(({ name }) => name === 'later');
  if (!label) throw new Error('no label');
  const call = refusal(phone.client.workflow.removeLabel({ id: label.id }));
  const { id: approvalId } = await asked(t, 'workflow.removeLabel');
  const item = async (who: Desktop['client']) => {
    const { items } = await who.inbox.list({ filter: 'all' });
    return items.find((one) => one.approvalId === approvalId);
  };
  await expect.poll(async () => (await item(t.client))?.decision, POLL).toBeDefined();
  expect((await item(t.client))?.decision?.options).toEqual(['allow-once', 'deny']);
  const seen = await item(phone.client);
  expect(seen?.decision).toEqual({ approvalId, options: [] });
  const latest = await phone.client.inbox.latest({});
  expect(latest.find(({ id }) => id === seen?.id)?.decision?.options).toEqual([]);
  // The rows say that something waits, for everybody.
  expect((await phone.client.needsYou.list({})).items).toMatchObject([{ approvalId }]);
  await expect(phone.client.approvals.answer({ approvalId, answer: 'deny' })).rejects.toMatchObject(
    { code: 'approval.forbidden_principal' },
  );
  await answer(t, { id: approvalId }, 'deny');
  await call;

  // A question for anybody has buttons on a phone that may answer, and on no other.
  await x.question();
  const reader = await x.remote.device(['read']);
  const options = async (who: Desktop['client']) =>
    (await who.inbox.list({ filter: 'needs-you' })).items.map(({ decision }) => decision?.options.length ?? 0); // prettier-ignore
  await expect.poll(() => options(t.client), POLL).toEqual([expect.any(Number)]);
  expect(await options(phone.client)).toEqual(await options(t.client));
  expect(await options(reader.client)).toEqual([0]);
  await t.client.guardrails.engageKillSwitch({});
});

it('L25 AC 25: a phone that confirms its own calls has the buttons for them', async () => {
  const x = await open(null);
  const phone = await trusted(x.t, x.remote);
  const { value } = await x.t.client.workflow.addLabel({ name: 'own', hue: 1 });
  const label = value.labels.find(({ name }) => name === 'own');
  if (!label) throw new Error('no label');
  const own = refusal(phone.client.workflow.removeLabel({ id: label.id }));
  const { id: approvalId } = await asked(x.t, 'workflow.removeLabel');
  const options = async (who: Desktop['client']) =>
    (await who.inbox.list({ filter: 'all' })).items.find((one) => one.approvalId === approvalId)
      ?.decision?.options;
  await expect.poll(() => options(phone.client), POLL).toEqual(['allow-once', 'deny']);
  expect(await options(x.phone.client)).toEqual([]);
  await answer(x.t, { id: approvalId }, 'deny');
  await own;
});

it('L25 AC 32: a run that lost its credential is one thing everywhere', async () => {
  const x = await open(0);
  const { conversationId } = await x.t.chat();
  await x.t.load([{ error: { kind: 'auth' } }]);
  const { value } = await x.t.client.sessions.send({ conversationId, text: 'Go', uploadIds: [], delivery: 'queue' }); // prettier-ignore
  const run = x.t.db.prepare('select status, hold_reason as hold from runs where id = ?');
  await expect.poll(() => run.get(value.runId), POLL).toEqual({ status: 'held', hold: 'credentials' }); // prettier-ignore
  await expect.poll(x.pushes, POLL).toHaveLength(1);
  const key = `run:${value.runId ?? ''}`;
  expect((await x.t.client.needsYou.list({})).items).toMatchObject([
    { key, reason: 'credentials' },
  ]);
  const held = x.t.db
    .prepare('select id, kind, variant, read_at from inbox_items where needs_you_key = ?')
    .all(key) as { id: string }[];
  expect(held).toMatchObject([{ kind: 'failed', variant: 'held', read_at: null }]);
  // The connection has an item of its own (L25 §5.2), which is about more than this run.
  const about = x.t.db.prepare('select title_key from inbox_items where id = ?').pluck();
  const shown = x.shown().map(({ params }) => (params as { id: string }).id);
  expect(shown.filter((id) => id === held[0]?.id)).toHaveLength(1);
  expect(shown.filter((id) => id !== held[0]?.id).map((id) => about.get(id))).toEqual([
    'inbox.provider_auth',
  ]);
  expect(x.pushes()).toMatchObject([{ itemId: held[0]?.id }]);
  await x.pass(5 * MINUTE);
  expect(x.pushes()).toHaveLength(1);
});

it('L25 AC 32: two runs held on one budget are two things and one summary', async () => {
  const x = await open(0, {}, [cloudModels]);
  const { client, db } = x.t;
  const { modelId, providerId } = await cloud(x.t);
  await client.guardrails.setBudget({ scope: 'workspace-month', limitMicroUsd: 1_000_000 });
  const start = async (name: string) => {
    const form = tableForm(providerId, { name, modelId });
    const { value: agent } = await client.agents.create({ form });
    const { value: dm } = await client.conversations.create({ kind: 'dm', agentIds: [agent.id] });
    const { value } = await client.sessions.send({ conversationId: dm.id, text: 'Go', uploadIds: [], delivery: 'queue' }); // prettier-ignore
    const run = db.prepare('select status, hold_reason as hold from runs where id = ?');
    await expect
      .poll(() => (x.t.clock.advance(0), run.get(value.runId)), POLL)
      .toEqual({ status: 'held', hold: 'budget' });
    return `run:${value.runId ?? ''}`;
  };
  const first = { stream: [{ toolCall: { name: 'list_dir', args: { path: '.' } } }], usage: { input: 600_000, output: 10 } }; // prettier-ignore
  await x.t.load([first, done], providerId);
  // The call of the first one uses the budget up. The second one is held before it starts.
  const keys = [await start('Ada'), await start('Bob')].toSorted();
  const rows = async () => (await client.needsYou.list({})).items;
  await expect.poll(rows, POLL).toHaveLength(2);
  expect((await rows()).map(({ key, reason }) => ({ key, reason })).toSorted((a, b) => a.key.localeCompare(b.key))).toEqual(
    keys.map((key) => ({ key, reason: 'budget' })),
  ); // prettier-ignore
  const items = db
    .prepare(
      "select needs_you_key as key, variant, read_at as readAt from inbox_items where kind = 'failed' order by needs_you_key",
    )
    .all() as { key: string | null; variant: string | null }[];
  expect(items.filter(({ key }) => key !== null)).toEqual(
    keys.map((key) => ({ key, variant: 'held', readAt: null })),
  );
  expect(items.filter(({ key }) => key === null)).toMatchObject([{ variant: 'budget' }]);
});
