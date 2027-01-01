import { createHmac } from 'node:crypto';
import { expect, it, onTestFinished } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import type { SourceDefinition } from './ports';
import { fakeVendor, intakeHarness, issue, occurrence, sourceOf, TEAM } from './testing';

const MINUTE = 60_000;
const scope = { scope: { kind: 'team', ids: ['T1'] } };

function setup(patch: Partial<SourceDefinition> = {}, source = 'linear') {
  const vendor = fakeVendor();
  const x = intakeHarness(migratedTestDb(), [sourceOf(source, vendor, patch)]);
  onTestFinished(() => x.close());
  return { x, vendor: vendor.state, accountId: x.addAccount(source) };
}
async function verified(s: ReturnType<typeof setup>) {
  const sub = await s.x.subscribe('linear', s.accountId);
  s.vendor.delivery = [];
  expect((await s.x.deliver(sub.token, 'hello')).status).toBe(202);
  await s.x.flush();
  return sub;
}

it('L18 AC 45: one change by webhook and by poll, in either order, is one event and one run', async () => {
  const s = setup();
  const { x, vendor } = s;
  const id = await x.watch('linear', 'issue.status_changed', scope);
  const sub = await verified(s);
  const seen = (status: string, change: string) =>
    issue('i1', { state: { status }, version: change, changeIds: { status: `h${change}` } });
  vendor.delivery = [seen('todo', '1')];
  await x.deliver(sub.token, 'd1');
  vendor.delivery = [seen('done', '2')];
  await x.deliver(sub.token, 'd2');
  vendor.polls = [{ events: [seen('done', '2')] }];
  await x.pass(16 * MINUTE);
  expect(x.received()).toMatchObject([{ via: 'webhook', dedupKey: 'issue:i1:status:h2' }]);

  vendor.polls = [{ events: [seen('todo', '3')] }];
  await x.pass(16 * MINUTE);
  vendor.delivery = [seen('todo', '3')];
  expect((await x.deliver(sub.token, 'd3')).status).toBe(202);
  await x.flush();
  expect(x.received().map(({ via }) => via)).toEqual(['webhook', 'poll']);
  expect(x.h.runs(id)).toHaveLength(2);
});

it('L18 AC 45: a Stripe event on both paths is one, known by its own id', async () => {
  const { x, vendor, accountId } = setup(
    {
      events: [{ name: 'invoice.paid', fields: [], scope: null, created: true }],
      resources: () => [TEAM],
    },
    'stripe',
  );
  const id = await x.watch('stripe', 'invoice.paid');
  const sub = await x.subscribe('stripe', accountId);
  const paid = occurrence('invoice.paid', 'in_1', { key: 'evt:evt_1' });
  vendor.delivery = [paid];
  await x.deliver(sub.token, 'evt_1');
  vendor.polls = [{ events: [paid] }];
  await x.pass(16 * MINUTE);
  expect(x.received()).toMatchObject([{ dedupKey: 'evt:evt_1', via: 'webhook' }]);
  expect(x.h.runs(id)).toHaveLength(1);
});

it('L18 §5.7.3: all orders of poll, webhook and stream leave one event and one run', async () => {
  const orders = [
    ['poll', 'webhook', 'stream'],
    ['poll', 'stream', 'webhook'],
    ['webhook', 'poll', 'stream'],
    ['webhook', 'stream', 'poll'],
    ['stream', 'poll', 'webhook'],
    ['stream', 'webhook', 'poll'],
  ];
  let emit: ((event: ReturnType<typeof occurrence>) => Promise<void>) | undefined;
  const s = setup({
    stream: {
      run: (_account, _interest, put, signal) => {
        emit = (event) => put([event], event.key);
        return new Promise((resolve) => signal.addEventListener('abort', () => resolve()));
      },
    },
  });
  const { x, vendor } = s;
  const id = await x.watch('linear', 'comment.created', scope);
  const sub = await verified(s);
  for (const [i, order] of orders.entries()) {
    const event = occurrence('comment.created', `c${i}`);
    for (const path of order) {
      if (path === 'stream') await emit?.(event);
      if (path === 'webhook') {
        vendor.delivery = [event];
        expect((await x.deliver(sub.token, `d${i}`)).status).toBe(202);
      }
      if (path === 'poll') {
        vendor.polls = [{ events: [event] }];
        await x.pass(15 * MINUTE);
      }
      await x.flush();
      // A run left alone would time out while the clock moves on, and pause the automation.
      if (path === order[0]) await x.h.end();
    }
    expect(x.received()).toHaveLength(i + 1);
    expect(x.received().at(-1)?.['via']).toBe(order[0]);
  }
  expect(x.h.runs(id)).toHaveLength(6);
});

it('L18 AC 57: an older delivery is dropped, and one without a version is read again once', async () => {
  const s = setup();
  const { x, vendor } = s;
  await x.watch('linear', 'issue.status_changed', scope);
  const sub = await verified(s);
  vendor.polls = [{ events: [issue('i1', { state: { status: 'done' }, version: '20' })] }];
  await x.pass(16 * MINUTE);
  vendor.delivery = [issue('i1', { state: { status: 'todo' }, version: '10' })];
  await x.deliver(sub.token, 'late');
  expect(x.received()).toEqual([]);
  expect(vendor.calls.read).toBe(0);

  // Without versions: the item says what is true now.
  vendor.delivery = [issue('i2', { state: { status: 'unresolved' } })];
  await x.deliver(sub.token, 'n1');
  const stored = () =>
    x.h.db.conn.prepare("select fields, change_seq from event_items where item_id = 'i2'").get();
  const before = stored();
  vendor.current = issue('i2', { state: { status: 'unresolved' } });
  vendor.delivery = [issue('i2', { state: { status: 'resolved' } })];
  await x.deliver(sub.token, 'n0');
  expect(vendor.calls.read).toBe(1);
  expect(x.received()).toEqual([]);
  expect(stored()).toEqual(before);
  vendor.polls = [{ events: [issue('i2', { state: { status: 'unresolved' } })] }];
  await x.pass(16 * MINUTE);
  expect(x.received()).toEqual([]);

  vendor.current = issue('i2', { state: { status: 'ignored' } });
  vendor.delivery = [
    issue('i2', { state: { status: 'resolved' }, fields: { status: 'resolved' } }),
  ];
  await x.deliver(sub.token, 'n2');
  expect(vendor.calls.read).toBe(2);
  expect(JSON.parse(String((stored() as { fields: string }).fields))).toEqual({
    status: 'ignored',
  });
  expect(x.received()).toHaveLength(1);

  const events = x.h.db.conn.prepare('select count(*) from event_keys').pluck();
  const keys = events.get();
  const again = await x.deliver(sub.token, 'n2');
  expect(again).toMatchObject({ status: 200, body: '{"duplicate":true}' });
  expect(events.get()).toBe(keys);
});

it('L18 AC 64: the record of the vendor tells a change of an item nobody had seen', async () => {
  const s = setup();
  const { x, vendor } = s;
  await x.watch('linear', 'issue.status_changed', scope);
  await x.watch('linear', 'issue.assigned', scope);
  const sub = await verified(s);
  const state = { status: 'done', assignee: 'ada', title: 'New' };
  vendor.delivery = [issue('i1', { state, previous: { title: 'Old' } })];
  await x.deliver(sub.token, 'd1');
  expect(x.received()).toEqual([]);
  expect(x.h.db.conn.prepare('select count(*) from event_items').pluck().get()).toBe(1);
  vendor.delivery = [issue('i2', { state, previous: { status: 'todo' } })];
  await x.deliver(sub.token, 'd2');
  expect(x.received()).toMatchObject([{ name: 'issue.status_changed' }]);
});

it('L18 AC 46: a verified webhook slows the poll, and two misses in a day bring it back', async () => {
  const s = setup();
  const { x, vendor } = s;
  const id = await x.watch('linear', 'comment.created', scope);
  expect(x.polls()).toMatchObject([{ mode: 'primary', interval_s: 60 }]);
  await verified(s);
  expect(x.subs()).toMatchObject([{ state: 'verified' }]);
  expect(x.polls()).toMatchObject([{ mode: 'reconcile', interval_s: 900 }]);
  vendor.polls = [{ events: [occurrence('comment.created', 'c1')] }];
  await x.pass(16 * MINUTE);
  expect(x.received()).toHaveLength(1);
  expect(x.h.runs(id)).toHaveLength(1);
  expect(x.subs()).toMatchObject([{ state: 'verified' }]);
  vendor.polls = [{ events: [occurrence('comment.created', 'c2')] }];
  await x.pass(15 * MINUTE);
  expect(x.subs()).toMatchObject([
    { state: 'failing', last_error: 'automation.subscription_unverified' },
  ]);
  expect(x.polls()).toMatchObject([{ mode: 'primary', interval_s: 60 }]);
});

it('L18 AC 77: 600 deliveries a minute, then 429, and what was refused is no miss', async () => {
  const s = setup();
  const { x, vendor } = s;
  const id = await x.watch('linear', 'comment.created', scope);
  const sub = await verified(s);
  await x.pass(MINUTE);
  const answers = new Map<number, number>();
  for (let i = 0; i < 601; i += 1) {
    const { status } = await x.deliver(sub.token, `f${i}`);
    answers.set(status, (answers.get(status) ?? 0) + 1);
  }
  expect([...answers]).toEqual([
    [202, 600],
    [429, 1],
  ]);
  expect(x.subs()[0]?.last_throttled_at).toBe(x.h.now());
  vendor.polls = [{ events: [occurrence('comment.created', 'c1')] }];
  await x.pass(16 * MINUTE);
  expect(x.h.runs(id)).toHaveLength(1);
  vendor.polls = [{ events: [occurrence('comment.created', 'c2')] }];
  await x.pass(15 * MINUTE);
  // The second pass covers no refusal, so it is the first miss.
  expect(x.subs()).toMatchObject([{ state: 'verified' }]);
}, 60_000);

it('L18 AC 74: under the kill switch deliveries are kept and nothing starts', async () => {
  const s = setup();
  const { x, vendor, accountId } = s;
  const linked: string[] = [];
  x.links.push({
    source: 'linear',
    accountId,
    resource: TEAM,
    linkId: 'lnk_1',
    events: ['comment.created'],
  });
  x.h.automations.workEvents.consume({
    name: 'links',
    events: ['integration.event_received'],
    handle: (event) => void linked.push(event.id),
  });
  const id = await x.watch('linear', 'comment.created', scope);
  const hook = await x.h.webhook(x.h.addAgent());
  const sub = await verified(s);
  x.h.state.killed = true;
  for (const n of ['c1', 'c2']) {
    vendor.delivery = [occurrence('comment.created', n)];
    expect((await x.deliver(sub.token, n)).status).toBe(202);
    await x.flush();
  }
  expect(x.received()).toHaveLength(2);
  expect(linked).toHaveLength(2);
  expect(x.h.starts).toEqual([]);
  expect(x.h.runs(id)).toMatchObject([
    { status: 'skipped', skip_reason: 'kill-switch', missed_count: 2 },
  ]);
  const { webhook_token: token, webhook_secret_ref: ref } = x.h.row(hook);
  const time = Math.floor(x.h.now() / 1_000);
  const signature = createHmac('sha256', x.h.secrets.get(ref ?? '') ?? '')
    .update(`${time}.{}`)
    .digest('hex');
  const headers = { 'koda-signature': `t=${time},v1=${signature}`, 'koda-delivery': 'k1' };
  expect((await x.h.request(`/hooks/${token}`, headers, '{}')).status).toBe(503);
});

it('L18 §4.3: a delivery is checked before it is read, and nothing is kept of a refused one', async () => {
  const s = setup();
  const { x } = s;
  await x.watch('linear', 'comment.created', scope);
  const sub = await verified(s);
  expect((await x.h.request('/events/unknown-token-000', {}, '{}')).status).toBe(404);
  expect((await x.deliver(sub.token, 'big', { text: 'x'.repeat(300_000) })).status).toBe(413);
  for (let i = 0; i < 5; i += 1)
    expect((await x.deliver(sub.token, `bad${i}`, {}, { secret: 'wrong' })).status).toBe(401);
  expect(x.subs()).toMatchObject([
    { state: 'failing', last_error: 'automation.subscription_unverified' },
  ]);
  let deep: object = {};
  for (let i = 0; i < 40; i += 1) deep = { deep };
  expect((await x.deliver(sub.token, 'deep', deep)).status).toBe(400);
  expect(
    x.h.db.conn
      .prepare("select count(*) from event_keys where dedup_key glob 'dlv:*'")
      .pluck()
      .get(),
  ).toBe(1);
  // One that is right again proves the address.
  expect((await x.deliver(sub.token, 'good')).status).toBe(202);
  expect(x.subs()).toMatchObject([{ state: 'verified', last_error: null }]);
});

it('L18 §4.3: a delivery that could not be stored leaves no trace, so the retry brings it', async () => {
  const s = setup();
  const { x, vendor } = s;
  const id = await x.watch('linear', 'issue.status_changed', scope);
  const sub = await verified(s);
  vendor.delivery = [issue('i1', { state: { status: 'todo' } })];
  await x.deliver(sub.token, 'd0');
  vendor.delivery = [issue('i1', { state: { status: 'done' } })];
  const read = s.vendor;
  Object.defineProperty(read, 'current', {
    configurable: true,
    get: () => {
      throw new Error('vendor is away');
    },
  });
  expect((await x.deliver(sub.token, 'd1')).status).toBe(503);
  Object.defineProperty(read, 'current', {
    configurable: true,
    value: issue('i1', { state: { status: 'done' } }),
  });
  expect((await x.deliver(sub.token, 'd1')).status).toBe(202);
  await x.flush();
  expect(x.h.runs(id)).toHaveLength(1);
  // The retry of a delivery whose answer was lost changes nothing.
  expect((await x.deliver(sub.token, 'd1')).status).toBe(200);
});

it('L18 AC 74: a locked vault answers 503 and marks nothing', async () => {
  const s = setup();
  const { x } = s;
  await x.watch('linear', 'comment.created', scope);
  const sub = await verified(s);
  x.state.locked = true;
  expect((await x.deliver(sub.token, 'd1')).status).toBe(503);
  expect(x.subs()).toMatchObject([{ state: 'verified' }]);
});
