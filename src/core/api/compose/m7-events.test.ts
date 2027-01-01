import { expect, it, vi } from 'vitest';
import {
  bob,
  linearAgent,
  linearDesktop,
  linearWebhook,
  reply,
  trigger,
  watching,
} from './m7-linear-fixture';
import { MINUTE } from './m7-events-fixture';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { POLL, desktopFixture } from './m4-fixture';
import { done } from './m4-proposal-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));

it('L18 AC 48: the catalogue says what Linear lacks until its API credential is there', async () => {
  const x = await linearDesktop(desktop, { credential: false });
  const catalog = () => x.t.client.automations.eventCatalog({});
  const linear = async () => (await catalog()).find(({ source }) => source === 'linear');
  expect(await linear()).toMatchObject({ accountIds: [x.accountId], needs: 'api-credential' });
  // The token of the MCP server is no credential of the API, and the vendor says so.
  await expect(x.addCredential(x.linear.state.mcpToken)).rejects.toMatchObject({
    code: 'integrations.api_credential_invalid',
  });
  expect(await linear()).toMatchObject({ needs: 'api-credential' });
  await x.addCredential();
  expect(await linear()).not.toHaveProperty('needs');
  const known = new Set((await catalog()).map(({ source }) => source));
  for (const id of ['github', 'gitlab', 'bitbucket', 'jira', 'slack', 'gmail', 'sentry', 'stripe'])
    expect(known).toContain(id);
});

it('L22 §5.6: the status bar shows the events of an app as a job, and "Sync now" reads them', async () => {
  const x = await linearDesktop(desktop);
  const agent = await linearAgent(x);
  await x.watch(agent.id, trigger(x.accountId));
  // Away from the last poll and from the next one.
  await x.pass(45_000, 5_000);
  const vendor = () => x.requests.filter((line) => line.startsWith('POST api.linear.app')).length;
  const before = vendor();
  const now = () => x.t.client.status.syncNow({ kinds: ['integration-events'] });
  await expect(now()).resolves.toMatchObject({ value: { started: 1 } });
  await vi.waitFor(() => expect(vendor()).toBeGreaterThan(before), POLL);
  // It started less than 30 s ago.
  await expect(now()).resolves.toMatchObject({ value: { started: 0 } });
});

it('L16 AC 40, L18 AC 68: an automation that answers in the thread runs once, and wakes a second one', async () => {
  const x = await linearDesktop(desktop);
  const agent = await linearAgent(x);
  const a = await x.watch(agent.id, trigger(x.accountId));
  await x.pass(2 * MINUTE);
  await x.t.load(reply);
  x.linear.comment('Please look', 'i1', bob);
  await x.ended(a);
  expect(x.linear.state.comments).toHaveLength(2);
  const b = await x.watch(agent.id, trigger(x.accountId));
  await x.t.load([done, done]);
  await x.pass(5 * MINUTE);
  await x.ended(b);
  expect(x.received()).toMatchObject([
    { name: 'comment.created', dedupKey: 'msg:i1:c1' },
    { dedupKey: 'msg:i1:c2', causedByAutomationId: a },
  ]);
  expect(x.payload('msg:i1:c2')).toMatchObject({ createdByKoda: true });
  expect(x.runs(a)).toMatchObject([{ status: 'success' }, { skip_reason: 'loop' }]);
  expect(x.runs(b)).toMatchObject([{ status: 'success', chain_depth: 1 }]);
});

it('L18 AC 68: the echo arrives by webhook before the answer of the tool', async () => {
  const x = await linearDesktop(desktop);
  const agent = await linearAgent(x);
  const a = await x.watch(agent.id, trigger(x.accountId));
  const hook = await linearWebhook(x.t, x.accountId);
  await x.pass(2 * MINUTE);
  const statuses: number[] = [];
  const create = (comment: object) => ({ action: 'create', type: 'Comment', data: comment });
  x.linear.state.onComment = async (comment) => {
    statuses.push(await hook.deliver(create(comment)));
  };
  await x.t.load(reply);
  statuses.push(await hook.deliver(create(x.linear.comment('Please look', 'i1', bob))));
  await x.ended(a);
  await x.pass(20 * MINUTE);
  expect(statuses).toEqual([202, 202]);
  expect(x.received()).toHaveLength(2);
  expect(x.runs(a)).toMatchObject([{ status: 'success' }, { skip_reason: 'loop' }]);
});

it('L18 AC 68: a comment tool that names no item is known by its author, and nobody else is', async () => {
  const x = await linearDesktop(desktop);
  x.linear.state.named = false;
  const agent = await linearAgent(x);
  const a = await x.watch(agent.id, trigger(x.accountId));
  await x.pass(2 * MINUTE);
  await x.t.load(reply);
  x.linear.comment('Please look', 'i1', bob);
  await x.ended(a);
  await x.t.load([done]);
  x.linear.comment('Thanks', 'i1', bob);
  await x.pass(3 * MINUTE);
  await x.ended(a, 2);
  expect(x.runs(a).map((run) => run.skip_reason ?? run.status)).toEqual([
    'success',
    'loop',
    'success',
  ]);
});

it('L18 AC 50: three triggers on one team are one request in each interval', async () => {
  const x = await watching(desktop);
  await x.watch(x.agent.id, trigger(x.accountId, 'issue.created'));
  await x.watch(x.agent.id, trigger(x.accountId));
  await x.pass(MINUTE);
  const before = x.linear.state.asked.length;
  await x.pass(10 * MINUTE);
  expect(x.linear.state.asked.slice(before)).toEqual(Array(10).fill('KodaChanges'));
  expect(x.t.db.prepare('select count(*) from event_polls').pluck().get()).toBe(1);
});

it('L18 §5.7.3: a Core killed between the event and its run starts the run once after the boot', async () => {
  const x = await watching(desktop, 'comment.created');
  x.linear.comment('Please look', 'i1', bob);
  while (x.received().length === 0) {
    x.t.clock.advance(10_000);
    await new Promise((resolve) => setImmediate(resolve));
  }
  await x.t.restart(true);
  await x.t.load([done]);
  await x.ended(x.id);
  await x.pass(5 * MINUTE);
  expect(x.received()).toHaveLength(1);
  expect(x.runs(x.id)).toHaveLength(1);
});

it('L18 §4.5: removing the account takes its triggers, watches and webhooks in one step', async () => {
  const x = await watching(desktop);
  await linearWebhook(x.t, x.accountId);
  const count = (table: string) =>
    x.t.db.prepare(`select count(*) from ${table}`).pluck().get() as number;
  const enabled = async () => (await x.t.client.automations.get({ id: x.id as never })).enabled;
  expect(count('event_polls')).toBe(1);
  // The last step fails: nothing of the ones before it may stay.
  x.t.db.exec(`create trigger stop before delete on event_polls
    begin select raise(abort, 'the last step fails'); end`);
  const remove = async () => {
    await x.t.client.integrations.disconnectAccount(x.account as never);
  };
  await expect(remove()).rejects.toThrow();
  expect(await enabled()).toBe(true);
  expect(count('mcp_servers')).toBe(1);
  expect(count('event_subscriptions')).toBe(1);
  x.t.db.exec('drop trigger stop');
  await remove();
  expect(await enabled()).toBe(false);
  for (const table of ['mcp_servers', 'event_subscriptions', 'event_polls', 'event_items'])
    expect(count(table)).toBe(0);
  await x.pass(10 * MINUTE);
  expect(x.received()).toEqual([]);
});
