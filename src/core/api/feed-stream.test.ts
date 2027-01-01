import { MessageChannel } from 'node:worker_threads';
import { createORPCClient } from '@orpc/client';
import { RPCLink } from '@orpc/client/message-port';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { toKodaError } from '@koda/contracts/errors';
import type { FeedFrame, KodaClient } from '@koda/contracts/rpc';
import type { ChangeEntry } from '../db';
import { createInProcessClient } from './client';
import { createPortServer } from './message-port';
import { openTestCore } from './testing';

let t: ReturnType<typeof openTestCore>;
let client: KodaClient;
beforeEach(() => {
  t = openTestCore();
  client = createInProcessClient(t.core);
});
afterEach(() => t.close());

/** Lets queued promise callbacks and port messages run. */
async function settle(rounds = 5): Promise<void> {
  for (let i = 0; i < rounds; i++) await new Promise((resolve) => setImmediate(resolve));
}

function write(entries: ChangeEntry[]): number {
  return t.core.db.write((tx) => t.core.feed.append(tx, entries));
}

function upsert(topic: string, entityId: string | null): ChangeEntry {
  return { topic, entityId, op: 'upsert' };
}

/** Collects frames from `stream` until `until` is true, advancing the fake clock as needed. */
async function frames(
  stream: AsyncIterator<FeedFrame>,
  until: (got: FeedFrame[]) => boolean,
  stepMs = 50,
  maxSteps = 400,
): Promise<FeedFrame[]> {
  const got: FeedFrame[] = [];
  let pending = stream.next();
  for (let step = 0; step < maxSteps && !until(got); step++) {
    const result = await Promise.race([pending, settle().then(() => undefined)]);
    if (result === undefined) {
      t.clock.advance(stepMs);
      continue;
    }
    if (result.done) break;
    got.push(result.value);
    if (!until(got)) pending = stream.next();
  }
  return got;
}

const items = (got: FeedFrame[]) => got.flatMap((f) => (f.type === 'items' ? f.items : []));

describe('feed.changes resync (L01 §5.8)', () => {
  it('L01 AC 15: a cursor older than the retained window, or past the head, gets resync { head }', async () => {
    for (const key of ['a', 'b', 'c']) t.core.settings.set(key, 1, 'system');
    t.clock.advance(25 * 60 * 60 * 1000);
    t.core.feed.prune({ keepNewest: 1 });
    // The day boundary also publishes (budget rollover, L09 §5.13): read the head, do not assume it.
    const head = t.core.feed.head();
    expect(head).toBeGreaterThanOrEqual(3);
    const old = await client.feed.changes({ after: 0 });
    expect(await frames(old, (g) => g.length >= 1)).toEqual([{ type: 'resync', head }]);
    await old.return?.();

    // After a restore the client may hold a cursor the database never reached.
    const ahead = await client.feed.changes({ after: 99 });
    expect(await frames(ahead, (g) => g.length >= 1)).toEqual([{ type: 'resync', head }]);
    await ahead.return?.();
  });
});

describe('feed.changes topics (L01 §5.8)', () => {
  it('L01 AC 23: memory:agent:agt_1 is stored as (memory, agent:agt_1) and reaches memory and memory:agent:agt_1, not memory:workspace', async () => {
    const { toStoredTopic } = await import('@koda/contracts/topics');
    const stored = toStoredTopic('memory:agent:agt_1');
    expect(stored).toEqual({ topic: 'memory', entityId: 'agent:agt_1' });
    write([{ ...stored, op: 'invalidate' }]);

    const scoped = await client.feed.changes({ after: 0, topics: ['memory:agent:agt_1'] });
    const collection = await client.feed.changes({ after: 0, topics: ['memory'] });
    const other = await client.feed.changes({ after: 0, topics: ['memory:workspace'] });
    for (const stream of [scoped, collection]) {
      const got = await frames(stream, (g) => g.length >= 1);
      expect(got[0]).toMatchObject({
        type: 'items',
        items: [{ topic: 'memory', entityId: 'agent:agt_1', op: 'invalidate' }],
      });
    }
    const quiet = await frames(other, (g) => g.length >= 1, 1_000);
    expect(quiet[0]).toMatchObject({ type: 'heartbeat' });
    for (const stream of [scoped, collection, other]) await stream.return?.();
  });

  it('filters entity topics by id', async () => {
    write([upsert('agents', 'agt_a'), upsert('agents', 'agt_b')]);
    const stream = await client.feed.changes({ after: 0, topics: ['agent:agt_b'] });
    const got = await frames(stream, (g) => g.length >= 1);
    expect(items(got)).toEqual([{ seq: 2, topic: 'agents', entityId: 'agt_b', op: 'upsert' }]);
    await stream.return?.();
  });
});

describe('feed.changes coalescing and heartbeat (L01 §5.7)', () => {
  it('L01 AC 34: two upserts and a delete of one (topic, entityId) within one window arrive as one delete', async () => {
    const stream = await client.feed.changes({ after: 0 });
    const pending = frames(stream, (g) => items(g).length >= 1, 10);
    await settle();
    write([upsert('agents', 'agt_x')]);
    write([upsert('agents', 'agt_x')]);
    write([{ topic: 'agents', entityId: 'agt_x', op: 'delete' }]);
    const got = await pending;
    expect(got).toEqual([
      {
        type: 'items',
        cursor: 3,
        items: [{ seq: 3, topic: 'agents', entityId: 'agt_x', op: 'delete' }],
      },
    ]);
    await stream.return?.();
  });

  it('L01 AC 34: an idle stream receives a heartbeat every 15 s', async () => {
    const stream = await client.feed.changes({ after: 0 });
    const got = await frames(stream, (g) => g.length >= 2, 1_000);
    expect(got).toEqual([
      { type: 'heartbeat', at: '2026-01-01T00:00:15.000Z' },
      { type: 'heartbeat', at: '2026-01-01T00:00:30.000Z' },
    ]);
    await stream.return?.();
  });
});

function viaPort() {
  const { port1, port2 } = new MessageChannel();
  createPortServer(t.core).attach(port1, { principal: 'local-desktop', clientId: 'port-1' });
  port2.start();
  const portClient: KodaClient = createORPCClient(new RPCLink({ port: port2 }));
  return { client: portClient, close: () => port2.close() };
}

describe('credit (L01 §5.7)', () => {
  for (const transport of ['in-process', 'message-port'] as const) {
    it(`L01 AC 16 (${transport}): a feed subscriber that stops acknowledging gets resync once its backlog passes 2 000 entries`, async () => {
      const connection =
        transport === 'in-process' ? { client, close: () => undefined } : viaPort();
      for (let i = 0; i < 2_000; i++) write([upsert('agents', `agt_${i}`)]);
      const stream = await connection.client.feed.changes({ after: 0, streamId: 'feed-credit-1' });
      const sent = await frames(stream, (g) => items(g).length >= 2_000);
      expect(items(sent)).toHaveLength(2_000);
      expect(sent.every((f) => f.type === 'items' && f.items.length <= 500)).toBe(true);

      // The buffer is full: the Core sends nothing more, and one more change overflows it.
      const next = frames(stream, (g) => g.length >= 1);
      await settle();
      write([upsert('agents', 'agt_more')]);
      expect(await next).toEqual([{ type: 'resync', head: 2_001 }]);
      await stream.return?.();
      connection.close();
    });
  }

  it('after a credit-overflow resync the Core sends no items until the client acknowledges the head', async () => {
    for (let i = 0; i < 2_000; i++) write([upsert('agents', `agt_${i}`)]);
    const stream = await client.feed.changes({ after: 0, streamId: 'feed-stall-1' });
    await frames(stream, (g) => items(g).length >= 2_000);
    const overflow = frames(stream, (g) => g.length >= 1);
    await settle();
    write([upsert('agents', 'agt_more')]);
    expect(await overflow).toEqual([{ type: 'resync', head: 2_001 }]);

    // Still not acknowledging: more changes bring no items, only heartbeats, and no new resync.
    const stalled = frames(stream, (g) => g.length >= 2, 1_000);
    await settle();
    for (let i = 0; i < 10; i++) write([upsert('agents', `agt_late_${i}`)]);
    const quiet = await stalled;
    expect(quiet.map((f) => f.type)).toEqual(['heartbeat', 'heartbeat']);

    // The client applied the resync and acknowledges its head: changes after it flow again.
    const resumed = frames(stream, (g) => items(g).length >= 10);
    await client.streams.ack({ streamId: 'feed-stall-1', cursor: 2_001 });
    const got = await resumed;
    expect(got.map((f) => f.type)).toEqual(['items']);
    expect(items(got)[0]).toMatchObject({ seq: 2_002, entityId: 'agt_late_0' });
    await stream.return?.();
  });

  it('a feed stream without a streamId cannot acknowledge: a credit-overflow resync ends it', async () => {
    for (let i = 0; i < 2_000; i++) write([upsert('agents', `agt_${i}`)]);
    const stream = await client.feed.changes({ after: 0 });
    await frames(stream, (g) => items(g).length >= 2_000);
    const overflow = frames(stream, (g) => g.length >= 2);
    await settle();
    write([upsert('agents', 'agt_more')]);
    // `frames` stops at the end of the iterator: the resync is the last frame.
    expect(await overflow).toEqual([{ type: 'resync', head: 2_001 }]);
    expect((await stream.next()).done).toBe(true);
    await settle();
    expect(t.core.streams.count()).toBe(0);
  });

  it('L01 AC 16: a subscriber that acknowledges every 100 frames never gets resync', async () => {
    const stream = await client.feed.changes({ after: 0, streamId: 'feed-credit-2' });
    let received = 0;
    for (let i = 0; i < 2_500; i++) {
      const pending = frames(stream, (g) => g.length >= 1, 50);
      await settle(1);
      write([upsert('agents', `agt_${i}`)]);
      const [frame] = await pending;
      expect(frame?.type).toBe('items');
      if (frame?.type === 'items') {
        received += frame.items.length;
        if (received % 100 === 0) {
          await client.streams.ack({ streamId: 'feed-credit-2', cursor: frame.cursor });
        }
      }
    }
    expect(received).toBe(2_500);
    await stream.return?.();
  }, 60_000);

  it('answers rpc.not_found to an ack for a stream the client does not have open', async () => {
    const error = await client.streams.ack({ streamId: 'nope-0001', cursor: 1 }).catch(toKodaError);
    expect(error).toMatchObject({ code: 'rpc.not_found' });
  });
});

describe('stream registry (L01 §5.7)', () => {
  it('L01 AC 31: the 257th stream of one client fails rpc.rate_limited and opens nothing', async () => {
    const streams = [];
    for (let i = 0; i < 256; i++) streams.push(await client.feed.changes({ after: 0 }));
    expect(t.core.streams.count()).toBe(256);
    const error = await client.feed.changes({ after: 0 }).catch(toKodaError);
    expect(error).toMatchObject({
      code: 'rpc.rate_limited',
      messageRef: { params: { retryAfterMs: 1_000 } },
    });
    expect(t.core.streams.count()).toBe(256);
    // Another client is not affected.
    const other = await createInProcessClient(t.core, 'local-desktop', 'c2').feed.changes({
      after: 0,
    });
    expect(t.core.streams.count()).toBe(257);
    await other.return?.();
    for (const stream of streams) await stream.return?.();
    expect(t.core.streams.count()).toBe(0);
  });

  it('streams.cancel ends the named stream and frees its slot', async () => {
    const stream = await client.feed.changes({ after: 0, streamId: 'cancel-me-1' });
    const pending = stream.next();
    await settle();
    await client.streams.cancel({ streamId: 'cancel-me-1' });
    expect((await pending).done).toBe(true);
    expect(t.core.streams.count()).toBe(0);
  });

  it('ends streams with end { reason: shutdown } when the Core drains', async () => {
    const stream = await client.feed.changes({ after: 0 });
    const pending = stream.next();
    await settle();
    t.core.lifecycle.ready();
    await t.core.drain('quit', 15_000);
    expect((await pending).value).toEqual({ type: 'end', reason: 'shutdown' });
  });
});
