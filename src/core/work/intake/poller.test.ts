import { expect, it, onTestFinished } from 'vitest';
import { fullDisk, migratedTestDb } from '../../db/testing';
import { KodaError } from '../../kernel';
import type { SourceDefinition } from './ports';
import { fakeVendor, intakeHarness, issue, occurrence, OWNER, sourceOf, TEAM } from './testing';

const MINUTE = 60_000;

function setup(source = 'linear', patch: Partial<SourceDefinition> = {}) {
  const vendor = fakeVendor();
  const x = intakeHarness(migratedTestDb(), [sourceOf(source, vendor, patch)]);
  onTestFinished(() => x.close());
  return { x, vendor: vendor.state, accountId: x.addAccount(source) };
}
const scope = (id = 'T1') => ({ scope: { kind: 'team', ids: [id] } });

it('L18 AC 15: only what is new after the first poll starts a run, and only once', async () => {
  const { x, vendor, accountId } = setup();
  vendor.polls = [
    { events: [occurrence('comment.created', 'old')] },
    {},
    { events: [occurrence('comment.created', 'c1')] },
    { events: [occurrence('comment.created', 'c1')] },
  ];
  const id = await x.watch('linear', 'comment.created', scope());
  expect(vendor.calls.poll).toBe(1);
  expect(x.received()).toEqual([]);
  const jobs = () =>
    x.h.db.conn.prepare("select id, state from sync_jobs where kind = 'integration-events'").all();
  expect(jobs()).toEqual([{ id: `integration-events:${accountId}`, state: 'idle' }]);

  await x.pass(MINUTE);
  expect(x.received()).toEqual([]);
  await x.pass(2 * MINUTE);
  expect(vendor.calls.poll).toBe(4);
  expect(x.received()).toHaveLength(1);
  expect(x.h.runs(id)).toHaveLength(1);

  await x.h.service.setEnabled({ id, enabled: false } as never, OWNER);
  await x.flush();
  expect(jobs()).toEqual([]);
  expect(x.polls()).toEqual([]);
});

it('L18 AC 50: triggers and a task link on one resource share one poll and one subscription', async () => {
  const { x, vendor, accountId } = setup();
  x.links.push({
    source: 'linear',
    accountId,
    resource: TEAM,
    linkId: 'lnk_1',
    events: ['issue.status_changed'],
  });
  await x.watch('linear', 'issue.created', scope());
  // What changed before the first position was told to nobody, so the link reads it itself.
  expect(x.missed).toEqual([TEAM]);
  await x.watch('linear', 'comment.created', scope());
  await x.watch('linear', 'comment.created', scope());
  expect(x.polls()).toHaveLength(1);
  const before = vendor.calls.poll;
  await x.pass(3 * MINUTE);
  expect(vendor.calls.poll - before).toBe(3);
  expect([...(vendor.interests.at(-1)?.events ?? [])].sort()).toEqual([
    'comment.created',
    'issue.created',
    'issue.status_changed',
  ]);
  const sub = await x.subscribe('linear', accountId);
  const again = await x.subscribe('linear', accountId);
  expect(again.id).toBe(sub.id);
  const [view] = await x.service.list({}, OWNER);
  expect(view?.usedBy.automationIds).toHaveLength(3);
  expect(view?.usedBy.taskLinkIds).toEqual(['lnk_1']);
});

it('L18 AC 49: a position the vendor lost starts no run and says so once for each trigger', async () => {
  const { x, vendor } = setup();
  const a = await x.watch('linear', 'comment.created', scope());
  const b = await x.watch('linear', 'issue.created', scope());
  vendor.polls = [{ gap: true, events: [occurrence('comment.created', 'c9')], cursor: 'fresh' }];
  await x.pass(MINUTE);
  expect(x.received()).toEqual([]);
  for (const id of [a, b])
    expect(x.h.runs(id)).toMatchObject([{ status: 'skipped', skip_reason: 'missed' }]);
  expect(x.polls()).toMatchObject([{ cursor: 'fresh' }]);
  expect(x.missed).toHaveLength(2);
});

it('L18 §5.7.2: a failing poll waits longer each time and honours the time the vendor asks', async () => {
  const { x, vendor } = setup();
  await x.watch('linear', 'comment.created', scope());
  const limit = new KodaError('rpc.rate_limited', { params: { retryAfterMs: 600_000 } });
  vendor.polls = [new KodaError('net.unreachable'), limit];
  await x.pass(MINUTE);
  const [first] = x.polls();
  expect(first).toMatchObject({ failures: 1, last_error: 'net.unreachable' });
  expect(Number(first?.['next_poll_at']) - x.h.now()).toBe(2 * MINUTE);
  await x.pass(2 * MINUTE);
  expect(Number(x.polls()[0]?.['next_poll_at']) - x.h.now()).toBe(10 * MINUTE);
  await x.pass(10 * MINUTE);
  expect(x.polls()).toMatchObject([{ failures: 0, last_error: null }]);
});

it('L18 §5.7.2: a vendor cannot ask for more than an hour, so one wrong header ends no events', async () => {
  const { x, vendor } = setup();
  await x.watch('linear', 'comment.created', scope());
  const year = 365 * 24 * 60 * MINUTE;
  vendor.polls = [new KodaError('rpc.rate_limited', { params: { retryAfterMs: year } })];
  await x.pass(MINUTE);
  expect(Number(x.polls()[0]?.['next_poll_at']) - x.h.now()).toBe(60 * MINUTE);
});

it('L18 §5.7.5: a poll that fails for half an hour is reported once, and its recovery too', async () => {
  const { x, vendor } = setup();
  await x.watch('linear', 'comment.created', scope());
  vendor.polls = Array.from({ length: 6 }, () => new KodaError('net.unreachable'));
  await x.pass(46 * MINUTE);
  expect(x.h.eventsNamed('integration.events_failing')).toMatchObject([
    { source: 'linear', resource: TEAM, path: 'poll', code: 'net.unreachable' },
  ]);
  await x.pass(60 * MINUTE);
  expect(x.h.eventsNamed('integration.events_failing')).toHaveLength(1);
  expect(x.polls()).toMatchObject([{ failures: 0 }]);
});

it('L18 AC 64: a source without a change record is silent at first sight and tells the next change', async () => {
  const { x, vendor } = setup();
  await x.watch('linear', 'issue.status_changed', scope());
  vendor.polls = [
    { events: [issue('i1', { state: { status: 'todo' } })] },
    { events: [issue('i1', { state: { status: 'done' } })] },
  ];
  await x.pass(MINUTE);
  expect(x.received()).toEqual([]);
  await x.pass(MINUTE);
  expect(x.received()).toMatchObject([
    { name: 'issue.status_changed', dedupKey: 'issue:i1:status:desktop:1' },
  ]);
});

it('L18 §5.7.3: the first look at an item is kept, so the change after it is told', async () => {
  const { x, vendor } = setup();
  vendor.polls = [
    { events: [issue('i1', { state: { status: 'todo' }, previous: { status: 'new' } })] },
    { events: [issue('i1', { state: { status: 'done' } })] },
  ];
  await x.watch('linear', 'issue.status_changed', scope());
  expect(x.received()).toEqual([]);
  await x.pass(MINUTE);
  expect(x.received()).toHaveLength(1);
});

it('L18 §5.7.2: a Core that stops between the answer and its commit asks for the same again', async () => {
  const { x, vendor } = setup();
  const id = await x.watch('linear', 'comment.created', scope());
  const cursor = x.polls()[0]?.['cursor'];
  vendor.polls = [{ events: [occurrence('comment.created', 'c1')] }];
  x.h.clock.advance(MINUTE);
  await x.down();
  expect(x.received()).toEqual([]);
  expect(x.h.db.conn.prepare('select cursor from event_polls').pluck().get()).toBe(cursor);
  vendor.polls = [{ events: [occurrence('comment.created', 'c1')] }];
  await x.up();
  await x.pass(MINUTE);
  expect(x.received()).toHaveLength(1);
  expect(x.h.runs(id)).toHaveLength(1);
});

it('L22 §5.6: "Sync now" reads an account at once, also after a poll that failed', async () => {
  const { x, vendor, accountId } = setup();
  await x.watch('linear', 'comment.created', scope());
  const job = `integration-events:${accountId}`;
  const now = (ids?: string[]) => x.intake.sync.runNow(ids);
  const before = vendor.calls.poll;
  expect(now(['integration-events:other'])).toEqual({ started: 0 });
  vendor.polls = [new KodaError('net.unreachable')];
  expect(now([job])).toEqual({ started: 1 });
  // The second request meets the first one still at work.
  expect(now()).toEqual({ started: 1 });
  await x.flush();
  expect(vendor.calls.poll).toBe(before + 1);
  expect(x.polls()).toMatchObject([{ failures: 1 }]);
  now();
  await x.flush();
  expect(vendor.calls.poll).toBe(before + 2);
  expect(x.polls()).toMatchObject([{ failures: 0 }]);
});

it('L22 §5.6: "Sync now" keeps the wait of the vendor and the pace of the source', async () => {
  const { x, vendor } = setup();
  await x.watch('linear', 'comment.created', scope());
  vendor.polls = [new KodaError('rpc.rate_limited', { params: { retryAfterMs: 600_000 } })];
  await x.pass(MINUTE);
  const before = vendor.calls.poll;
  expect(x.intake.sync.runNow()).toEqual({ started: 0 });
  await x.flush();
  expect(vendor.calls.poll).toBe(before);

  const slow = setup('jira', { minPollSeconds: 120 });
  await slow.x.watch('jira', 'comment.created', scope());
  const first = slow.vendor.calls.poll;
  expect(slow.x.intake.sync.runNow()).toEqual({ started: 0 });
  await slow.x.pass(3 * MINUTE);
  await slow.x.flush();
  expect(slow.vendor.calls.poll).toBeGreaterThan(first);
});

it('L22 §5.6: "Sync now" reads nothing after the stop', async () => {
  const { x, vendor } = setup();
  await x.watch('linear', 'comment.created', scope());
  await x.intake.stop();
  const before = vendor.calls.poll;
  expect(x.intake.sync.runNow()).toEqual({ started: 0 });
  expect(vendor.calls.poll).toBe(before);
});

it('R5769: a poll whose time could not be stored waits a minute and then goes on', async () => {
  const { x, vendor } = setup();
  await x.watch('linear', 'comment.created', scope());
  const before = vendor.calls.poll;
  const room = fullDisk(x.h.db);
  try {
    x.h.clock.advance(MINUTE);
    await x.intake.idle();
  } finally {
    room();
  }
  expect(vendor.calls.poll - before).toBeLessThanOrEqual(1);
  await x.pass(2 * MINUTE);
  expect(vendor.calls.poll - before).toBeGreaterThanOrEqual(2);
});
