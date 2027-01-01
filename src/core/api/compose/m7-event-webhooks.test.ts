import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import { expect, it, onTestFinished } from 'vitest';
import { bob, issue, linearWebhook, moved, watching } from './m7-linear-fixture';
import { MINUTE } from './m7-events-fixture';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture } from './m4-fixture';
import { done } from './m4-proposal-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));

it('L18 AC 45, L18 AC 57: webhook and poll of one change of Linear are one event and one run', async () => {
  const x = await watching(desktop);
  const hook = await linearWebhook(x.t, x.accountId);
  const told = () => x.received().map(({ dedupKey }) => dedupKey);
  await x.t.load([done, done, done]);

  x.linear.state.issues = [issue(x.at, 'Done', 3, 'h1')];
  await x.pass(MINUTE);
  expect(await hook.deliver(moved({ id: 'i1' }, { stateId: 's1' }), 'd1')).toBe(202);
  await x.pass(3 * MINUTE);
  expect(told()).toEqual(['issue:i1:status:h1']);
  expect(await hook.deliver(moved({ id: 'i1' }, { stateId: 's1' }), 'd1')).toBe(200);
  await x.ended(x.id);

  // The poll is first this time, and the delivery comes late.
  x.linear.state.issues = [issue(x.at, 'Review', 7, 'h2')];
  await x.until(() => told().length === 2, MINUTE);
  await hook.deliver(moved({ id: 'i1' }, { stateId: 's2' }));
  await x.pass(2 * MINUTE);
  expect(told()).toHaveLength(2);
  await x.ended(x.id, 1);
  expect(x.runs(x.id)).toHaveLength(2);

  // An older state than the stored one changes nothing.
  x.linear.state.issues = [issue(x.at, 'Todo', 5, 'h0')];
  await hook.deliver(moved({ id: 'i1' }, { stateId: 's3' }));
  await x.pass(MINUTE);
  expect(told()).toHaveLength(2);
});

it('L18 AC 64: an unknown issue whose title changed is stored, and one whose state changed is told', async () => {
  const x = await watching(desktop);
  const hook = await linearWebhook(x.t, x.accountId);
  const other = (id: string, change?: string) => ({ ...issue(x.at, 'Done', 1, change), id });
  x.linear.state.issues = [other('i7'), other('i8', 'h8')];
  await hook.deliver(moved({ id: 'i7' }, { title: 'Old', updatedAt: x.at(0) }));
  await hook.deliver(moved({ id: 'i8' }, { stateId: 's1', updatedAt: x.at(0) }));
  await x.pass(MINUTE);
  expect(x.received().map(({ name, dedupKey }) => [name, dedupKey])).toEqual([
    ['issue.status_changed', 'issue:i8:status:h8'],
  ]);
  expect(
    x.t.db.prepare("select count(*) from event_items where item_id in ('i7', 'i8')").pluck().get(),
  ).toBe(2);
});

it('L18 AC 51: a relay that passes the bytes on is accepted, and one that changes them is not', async () => {
  const x = await watching(desktop);
  const hook = await linearWebhook(x.t, x.accountId);
  const change = { text: (body: string) => body };
  // A relay keeps the headers and the bytes. It knows no secret.
  const relay = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += String(chunk);
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(request.headers))
      if (typeof value === 'string' && !['host', 'content-length', 'connection'].includes(name))
        headers[name] = value;
    response.writeHead(await hook.post(change.text(body), headers)).end();
  });
  await new Promise<void>((resolve) => relay.listen(0, '127.0.0.1', resolve));
  onTestFinished(() => void relay.close());
  const address = relay.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const send = async (id: string) => {
    const body = hook.body(moved({ id: 'i1' }, { title: 'Old' }));
    // eslint-disable-next-line no-restricted-globals -- the test is the vendor outside of Koda
    const answer = await fetch(`http://127.0.0.1:${port}/`, {
      method: 'POST',
      headers: { ...hook.sign(body), 'linear-delivery': id },
      body,
    });
    return answer.status;
  };
  expect(await send('r1')).toBe(202);
  change.text = (body) => body.replace('Old', 'New');
  expect(await send('r2')).toBe(401);
});

it('L18 AC 74: the kill switch keeps the deliveries of an account and starts nothing', async () => {
  const x = await watching(desktop, 'comment.created');
  const hook = await linearWebhook(x.t, x.accountId);
  const { value: open } = await x.t.client.automations.create({
    name: 'Hook',
    agentId: x.agent.id,
    prompt: 'Read',
    trigger: { kind: 'webhook' },
  } as never);
  const { webhook } = await x.t.client.automations.get({ id: open.id });
  x.t.dialogs.confirmed = true;
  const { value: key } = await x.t.client.automations.revealWebhookSecret({ id: open.id });
  await x.pass(MINUTE);
  await x.t.client.guardrails.engageKillSwitch({});
  const create = (body: string) => ({
    action: 'create',
    type: 'Comment',
    data: x.linear.comment(body, 'i1', bob),
  });
  expect(await hook.deliver(create('one'))).toBe(202);
  expect(await hook.deliver(create('two'))).toBe(202);
  const path = new URL(webhook?.url ?? 'http://x/').pathname;
  const at = String(Math.floor(x.t.clock.now() / 1_000));
  const v1 = createHmac('sha256', key.secret).update(`${at}.{}`).digest('hex');
  // eslint-disable-next-line no-restricted-globals -- the test is the sender outside of Koda
  const refused = await fetch(`http://127.0.0.1:${hook.port}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'koda-signature': `t=${at},v1=${v1}`,
      'koda-delivery': 'k1',
    },
    body: '{}',
  });
  expect(refused.status).toBe(503);
  await x.pass(MINUTE);
  expect(x.received()).toHaveLength(2);
  expect(x.runs(x.id)).toMatchObject([
    { status: 'skipped', skip_reason: 'kill-switch', missed_count: 2, run_id: null },
  ]);
});

it('L18 AC 77: the 601st delivery of a minute gets 429', async () => {
  const x = await watching(desktop);
  const hook = await linearWebhook(x.t, x.accountId);
  const statuses = new Map<number, number>();
  for (let i = 0; i < 601; i += 1) {
    const status = await hook.deliver({ action: 'create', type: 'Reaction', data: { id: `${i}` } });
    statuses.set(status, (statuses.get(status) ?? 0) + 1);
  }
  expect([...statuses]).toEqual([
    [202, 600],
    [429, 1],
  ]);
  expect(
    x.t.db.prepare('select last_throttled_at from event_subscriptions').pluck().get(),
  ).toBeGreaterThan(0);
});
