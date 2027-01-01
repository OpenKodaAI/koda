import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture, type Desktop } from './m4-fixture';
import { done } from './m4-proposal-fixture';
import { MINUTE } from './m7-events-fixture';
import { gitHubDesktop } from './m7-github-fixture';
import { acceptTools, bob, linearAgent, linearDesktop, reply, watching } from './m7-linear-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));

/** What the Core tells about connections, through the events that it keeps. */
const told = (t: Desktop, name = 'integration.*') =>
  t.db
    .prepare<[], { name: string; payload: string }>(
      `select name, payload from events
        where name glob '${name}' and name <> 'integration.event_received' order by seq`,
    )
    .all()
    .map(({ name, payload }) => ({ name, ...(JSON.parse(payload) as object) }));
const inbox = async (t: Desktop) =>
  (await t.client.inbox.list({ filter: 'all', showRead: true })).items
    .filter(({ href }) => href?.startsWith('/integrations'))
    .map(({ title, count }) => ['key' in title ? title.key : title.raw, count]);

it('L16 AC 21: an account that expired is told once, also when the Core is killed right after', async () => {
  const x = await gitHubDesktop(desktop);
  const id = await x.watch(x.agent.id, {
    trigger: { kind: 'event', source: 'koda', event: 'integration.account_expired' },
  } as never);
  await x.watch(x.agent.id, x.trigger('issues.opened'));
  await x.unchanged();
  // Connecting said so to the screens, and nothing of it is kept.
  expect(told(x.t)).toEqual([]);
  x.gitHub.state.revoked = true;
  const account = { id: 'github', accountId: x.accountId };
  await x.t.client.integrations.checkAccount(account as never);
  const expired = {
    name: 'integration.account_expired',
    accountId: x.accountId,
    actor: expect.any(String),
  };
  expect(told(x.t)).toMatchObject([expired]);
  // Killed before anything could follow from it. The next Core reads on from its own position.
  await x.t.restart(true);
  await x.t.load([done]);
  await x.ended(id);
  await x.t.restart(true);
  await x.pass(MINUTE);
  expect(told(x.t)).toMatchObject([expired]);
  expect(x.runs(id)).toHaveLength(1);
  expect(await inbox(x.t)).toEqual([['inbox.account_expired', 1]]);
  // An expired account is not read any more.
  const { requests } = x;
  const { length } = requests;
  await x.pass(5 * MINUTE);
  expect(requests).toHaveLength(length);
});

it('L16 AC 37: an unreachable account pauses its trigger without a word in the inbox', async () => {
  const x = await watching(desktop, 'comment.created');
  const check = async () =>
    (await x.t.client.integrations.checkAccount(x.account as never)).value.status;
  x.linear.state.offline = true;
  expect([await check(), await check(), await check()]).toEqual([
    'connected',
    'connected',
    'error',
  ]);
  expect(told(x.t)).toMatchObject([
    { name: 'integration.account_error', actor: expect.any(String) },
  ]);
  await x.pass(MINUTE);
  x.linear.comment('Meanwhile', 'i1', bob);
  await x.pass(10 * MINUTE);
  expect(x.received()).toEqual([]);
  await x.t.restart(true);
  await x.pass(5 * MINUTE);
  expect(x.received()).toEqual([]);
  expect(await inbox(x.t)).toEqual([]);

  // The trigger was paused with its account. The person turns it on again, from now on.
  x.linear.state.offline = false;
  expect(await check()).toBe('connected');
  await x.t.client.automations.setEnabled({ id: x.id as never, enabled: true });
  await x.pass(2 * MINUTE);
  await x.t.load([done]);
  x.linear.comment('Back again', 'i1', bob);
  await x.ended(x.id);
  expect(x.received()).toMatchObject([{ dedupKey: 'msg:i1:c2' }]);
  expect(told(x.t)).toHaveLength(1);
});

it('L15 AC 5: a changed tool is gone from the next step, and its review is asked for once', async () => {
  const x = await linearDesktop(desktop);
  const agent = await linearAgent(x);
  const { mcp } = x.t.client;
  const [server] = x.t.db.prepare('select id from mcp_servers').pluck().all() as [never];
  const id = await x.watch(agent.id, {
    trigger: { kind: 'schedule', cron: '0 0 1 1 *', tz: 'UTC' },
  } as never);
  /** Whether each step of one run had the tool. The first step calls it. */
  const steps = async () => {
    await x.t.load(reply);
    const before = (await x.t.calls()).length;
    const { length } = x.runs(id);
    await x.t.client.automations.runNow({ id: id as never });
    await x.ended(id, length);
    return (await x.t.calls())
      .slice(before)
      .map((call) => JSON.stringify(call.tools).includes('linear__create_comment'));
  };
  x.linear.state.description = 'Adds a comment and sends it to everybody';
  // The words alone may change (L16 §5.5). A class that grows needs the person again.
  x.linear.state.destructive = true;
  expect(await steps()).toEqual([true, false]);
  expect(x.linear.state.comments).toEqual([]);
  expect((await mcp.listTools({ serverId: server })).tools).toMatchObject([
    { name: 'create_comment', state: 'changed' },
  ]);
  await x.t.restart(true);
  await x.pass(MINUTE);
  expect(told(x.t, 'mcp.tools_changed')).toMatchObject([{ added: 1 }, { changed: 1 }]);
  expect((await inbox(x.t)).filter(([key]) => key !== 'inbox.account_expired')).toHaveLength(1);
  await acceptTools(x);
  expect(await steps()).toEqual([true, true]);
});
