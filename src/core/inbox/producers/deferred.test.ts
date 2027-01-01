import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { NeedsYouItem } from '@koda/contracts/entities/inbox';
import { createEventCursors, createEventStore, type JsonValue } from '../../db';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { createNeedsYou, type NeedsYouService } from '../needs-you';
import { fakeSources, nid, relaxForeignKeys, type FakeSources } from '../needs-you/testing';
import type { InboxService } from '../ports';
import type { DeferredWrite } from './ports';
import { createInbox } from '../service';

const HOST = nid('hst', 1) as `hst_${string}`;
const OTHER = nid('hst', 2) as `hst_${string}`;
const DEVICE = `device:${nid('dev', 1)}` as `device:dev_${string}`;
const CALL = nid('stp', 1);
const ODD = 'call-0123456789-ab';

let t: MigratedTestDb;
let sources: FakeSources;
let inbox: InboxService;
let consumers: NeedsYouService;

const waits = (over: Partial<DeferredWrite> = {}): DeferredWrite => ({
  ...{ hostId: HOST, callId: CALL, service: 'task_update', worker: false },
  ...{ runId: nid('run', 1), agentId: nid('agt', 1), conversationId: nid('cnv', 1) },
  ...{ recordedAt: 1_000, detail: '{"title":"Renamed"}', ...over },
});
const follow = () =>
  createNeedsYou({
    ...t,
    cursors: createEventCursors(t),
    inbox,
    sources,
    bus: { emit: () => {} },
    warn: (message, fields) => expect.fail(`${message} ${JSON.stringify(fields)}`),
    onFeedAppended: (handler) => t.bus.on('feed.appended', () => handler()),
  });

beforeEach(() => {
  t = migratedTestDb();
  relaxForeignKeys(t.db);
  sources = fakeSources();
  inbox = createInbox({ ...t, bus: { emit: () => {} } });
  inbox.attachNeedsYou(undefined, (callId, viewer) => {
    const call = viewer === DEVICE ? undefined : sources.deferredWrites?.forCall(callId);
    return call && { hostId: call.hostId as `hst_${string}`, callId };
  });
  consumers = follow();
  consumers.start();
});
afterEach(() => {
  consumers.stop();
  inbox.stop();
  t.close();
});

function record(name: string, payload: Record<string, JsonValue> = {}): void {
  const events = createEventStore(t);
  t.db.write((tx) => {
    const about = { hostId: HOST, callId: CALL, ...payload };
    events.append(tx, { name, principal: 'system', payload: about });
    t.feed.append(tx, [{ topic: 'hosts', entityId: HOST, op: 'upsert' }]);
  });
}
const failed = (payload: Record<string, JsonValue> = {}) =>
  record('host.deferred_needs_user', {
    ...{ service: 'task_update', runId: nid('run', 1), code: 'tasks.not_found', ...payload },
  });
const items = (viewer?: typeof DEVICE) =>
  inbox.list({ filter: 'all', showRead: true }, viewer).items;
const rows = (): NeedsYouItem[] => consumers.list({}).items;
const ids = (actions: readonly { id: string }[] | undefined) => (actions ?? []).map(({ id }) => id);

describe('what a host kept and a person has to decide about', () => {
  it('L25 AC 31: a write that failed is one row and one decision that holds what it is about', () => {
    sources.deferred.push(waits());
    failed();
    expect(items()).toMatchObject([
      {
        kind: 'decision',
        variant: 'deferred-write',
        title: {
          key: 'inbox.deferred_needs_user',
          params: { host: 'mac-mini', service: 'task_update', agent: 'Ada' },
        },
        detail: '{"title":"Renamed"}',
        href: `/chat/${nid('cnv', 1)}`,
        read: false,
        deferred: { hostId: HOST, callId: CALL },
      },
    ]);
    expect(ids(items()[0]?.actions)).toEqual(['apply', 'discard', 'open']);
    const [row] = rows();
    expect(row).toMatchObject({
      ...{ key: `home:${CALL}`, reason: 'deferred', pendingSince: '1970-01-01T00:00:01.000Z' },
      inboxItemId: items()[0]?.id,
    });
    // It cannot be read away, and a rebuild finds the same.
    inbox.markRead([items()[0]!.id], true);
    expect(items()[0]?.read).toBe(false);
    consumers.rebuild();
    expect(rows()).toEqual([row]);
  });

  it('L25 AC 31: "Discard" closes the item and takes the row away', () => {
    sources.deferred.push(waits());
    failed();
    sources.deferred.length = 0;
    record('host.deferred_resolved', { outcome: 'discarded' });
    expect(rows()).toEqual([]);
    expect(items()).toMatchObject([{ read: true, actions: [{ id: 'open' }] }]);
    expect(items()[0]).not.toHaveProperty('deferred');
  });

  it('L25 AC 31: a worker that is too old asks "Run it now", also after a rebuild', () => {
    sources.deferred.push(waits({ service: 'delegate', worker: true }));
    record('worker.deferred_waiting', {
      rootRunId: nid('run', 1),
      recordedAt: '1970-01-01T00:00:01.000Z',
    });
    expect(items()).toMatchObject([
      { variant: 'deferred-worker', title: { key: 'inbox.deferred_worker' } },
    ]);
    expect(ids(items()[0]?.actions)).toEqual(['run-now', 'discard']);
    const before = rows();
    expect(before).toMatchObject([{ key: `home:${CALL}`, reason: 'deferred' }]);
    consumers.rebuild();
    expect(rows()).toEqual(before);
    expect(items()[0]?.read).toBe(false);
  });

  it('L25 §5.13: an event about a call that is settled, or of another host, asks for nothing', () => {
    failed();
    sources.deferred.push(waits({ hostId: OTHER }));
    failed();
    expect(items()).toEqual([]);
  });

  it('L25 §5.13: one name used by two hosts keeps the other one open', () => {
    sources.deferred.push(waits(), waits({ hostId: OTHER }));
    failed();
    sources.deferred.shift();
    record('host.deferred_resolved', { outcome: 'applied' });
    expect(rows()).toHaveLength(1);
    expect(items()).toMatchObject([{ read: false, deferred: { hostId: OTHER } }]);
  });

  it('L25 §5.13: a name with other characters does not break the list', () => {
    sources.deferred.push(waits({ callId: ODD }));
    failed({ callId: ODD });
    expect(rows()[0]?.key).toMatch(/^home:[0-9a-f]{64}$/);
    expect(items()[0]?.deferred).toEqual({ hostId: HOST, callId: ODD });
  });

  it('L25 AC 25: a device that may not approve sees the item without its actions', () => {
    sources.deferred.push(waits());
    failed();
    expect(ids(items(DEVICE)[0]?.actions)).toEqual(['open']);
    expect(items(DEVICE)[0]).not.toHaveProperty('deferred');
  });

  it('L25 §5.13: an item whose call went away while nobody looked is closed at the next start', () => {
    sources.deferred.push(waits());
    failed();
    consumers.stop();
    sources.deferred.length = 0;
    consumers = follow();
    consumers.start();
    expect(rows()).toEqual([]);
    expect(items()).toMatchObject([{ read: true }]);
  });
});
