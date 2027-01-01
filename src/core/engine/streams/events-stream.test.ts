import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SessionCursor } from '@koda/contracts/entities/message';
import type { SessionStreamItem } from '@koda/contracts/entities/session-events';
import { seededRandom } from '../../kernel/ids';
import { migratedTestDb } from '../../db/testing';
import { createSessionsService } from '../runs/service';
import { engineHarness, type EngineHarness } from '../runs/testing';
import { sessionEvents, type EventsCredit } from './events-stream';
import type { LiveItem } from './hub';

let h: EngineHarness;
let agentId: string;
let conversationId: string;
let service: ReturnType<typeof createSessionsService>;
let controller: AbortController;
beforeEach(() => {
  h = engineHarness(migratedTestDb());
  ({ agentId, conversationId } = h.addAgent('Ada', { taskLimit: 8 }));
  service = createSessionsService(h.core, (id) => h.conversations.get(id));
  controller = new AbortController();
});
afterEach(() => {
  controller.abort();
  h.close();
});

/** Pulls items until the stream would wait (a pending `next()` that does not settle now). */
async function drain(stream: AsyncGenerator<SessionStreamItem>): Promise<SessionStreamItem[]> {
  const out: SessionStreamItem[] = [];
  for (;;) {
    const next = stream.next();
    const settled = await Promise.race([
      next,
      new Promise<'idle'>((r) => setImmediate(() => r('idle'))),
    ]);
    if (settled === 'idle') {
      pending.set(stream, next);
      return out;
    }
    if (settled.done) return out;
    out.push(settled.value);
  }
}
const pending = new WeakMap<object, Promise<IteratorResult<SessionStreamItem>>>();
async function more(stream: AsyncGenerator<SessionStreamItem>): Promise<SessionStreamItem[]> {
  const first = pending.get(stream);
  pending.delete(stream);
  const out: SessionStreamItem[] = [];
  if (first) {
    const settled = await Promise.race([
      first,
      new Promise<'idle'>((r) => setImmediate(() => r('idle'))),
    ]);
    if (settled === 'idle') {
      pending.set(stream, first);
      return out;
    }
    if (settled.done) return out;
    out.push(settled.value);
  }
  return [...out, ...(await drain(stream))];
}

const open = (after?: SessionCursor, credit?: EventsCredit) =>
  sessionEvents(h.ctx, { conversationId, after, signal: controller.signal, credit });

/** The client of L06 §5.2 step 5: block text from snapshots, closed blocks and deltas. */
function client() {
  const blocks = new Map<string, string>();
  let cursor: SessionCursor | undefined;
  return {
    blocks,
    get cursor() {
      return cursor;
    },
    apply(items: readonly SessionStreamItem[]) {
      for (const item of items) {
        if (item.kind === 'live.snapshot') {
          cursor = item.asOf;
          for (const s of item.streaming) blocks.set(`${s.messageId}:${s.blockIndex}`, s.text);
        } else if (item.kind === 'event') {
          cursor = { sessionId: item.sessionId, seq: item.seq };
          const p = item.payload as {
            messageId?: string;
            index?: number;
            block?: { markdown?: string };
          };
          if (
            (item.type === 'message.block_snapshot' || item.type === 'message.block_closed') &&
            typeof p.block?.markdown === 'string'
          ) {
            blocks.set(`${p.messageId}:${p.index}`, p.block.markdown);
          }
        } else if (item.kind === 'delta' && item.channel === 'text') {
          const key = `${item.messageId}:${item.blockIndex}`;
          const text = blocks.get(key) ?? '';
          if (item.offset === text.length) blocks.set(key, text + item.text);
          else if (item.offset < text.length && item.offset + item.text.length > text.length) {
            blocks.set(key, text + item.text.slice(text.length - item.offset));
          }
        }
      }
    },
  };
}

describe('sessions.events (L06 §5.2)', () => {
  it('L06 AC 13: reloading mid-stream with after = asOf reproduces the exact text', async () => {
    const random = seededRandom(7);
    for (let round = 0; round < 5; round += 1) {
      const { runId } = h.send(conversationId, `q${round}`);
      const messageId = h.core.writer.startAgentMessage(runId, agentId);
      const words = Array.from({ length: 200 }, (_, i) => `w${round}.${i} `);
      const full = words.join('');
      const reloadAt = Math.floor(random() * words.length);
      let c: ReturnType<typeof client> | undefined;
      let stream: AsyncGenerator<SessionStreamItem> | undefined;
      for (let i = 0; i < words.length; i += 1) {
        if (i === reloadAt) {
          const page = service.messagesList({ conversationId, limit: 50 });
          c = client();
          stream = open(page.asOf);
          c.apply(await drain(stream));
        }
        h.core.writer.delta(messageId, 'text', words[i] ?? '');
        h.clock.advance(Math.floor(random() * 40));
        if (stream && c) c.apply(await more(stream));
      }
      h.ctx.hub.flush();
      if (stream && c) c.apply(await more(stream));
      expect(c?.blocks.get(`${messageId}:0`)).toBe(full);
      h.core.writer.complete(messageId, 'complete');
      h.core.transitions.apply(runId, 'final', 'system');
      controller.abort();
      controller = new AbortController();
    }
  });

  it('L06 AC 14: a subscriber out of credit gets lagged; resubscribing yields the same transcript', async () => {
    let room = 5;
    const credit: EventsCredit = { exhausted: () => room <= 0, sent: () => void (room -= 1) };
    const start = service.messagesList({ conversationId, limit: 50 }).asOf;
    const slow = open(start, credit);
    const fast = open(start);
    const a = client();
    const b = client();
    for (let i = 0; i < 4; i += 1) h.send(conversationId, `m${i}`);
    const first = await drain(slow);
    expect(first.at(-1)?.kind).toBe('lagged');
    a.apply(first);
    const lagged = first.at(-1);
    const resume = open(lagged?.kind === 'lagged' ? lagged.resumeAfter : undefined);
    const resumed = await drain(resume);
    a.apply(resumed);
    const all = await drain(fast);
    b.apply(all);
    const seqs = (items: SessionStreamItem[]) =>
      items.flatMap((i) => (i.kind === 'event' ? [i.seq] : []));
    expect(a.cursor).toEqual(b.cursor);
    expect(seqs(first).length).toBeGreaterThan(0);
    // adv-m3 engine #20: the same transcript, not only the same cursor — every event once, in order.
    const events = (items: SessionStreamItem[]) =>
      items.flatMap((i) => (i.kind === 'event' ? [`${i.seq}:${i.type}`] : []));
    expect([...events(first), ...events(resumed)]).toEqual(events(all));
    expect(service.messagesList({ conversationId, limit: 50 }).items.map((m) => m.id)).toHaveLength(
      4,
    );
  });

  it('L06 AC 13 (adv-m3 engine #3): events committed while the last replay page is yielded are delivered', async () => {
    const asOf = service.messagesList({ conversationId, limit: 50 }).asOf;
    h.send(conversationId, 'before reload');
    const stream = open(asOf);
    const first = await stream.next();
    expect(first.done).toBe(false);
    // The client applies the first replayed event; meanwhile a run commits more events.
    h.send(conversationId, 'during replay');
    const rest = await drain(stream);
    const items = [first.value as SessionStreamItem, ...rest];
    const seqs = items.flatMap((i) => (i.kind === 'event' ? [i.seq] : []));
    const head = h.ctx.log.lastSeq(asOf.sessionId);
    expect(seqs.at(-1)).toBe(head);
    expect(seqs).toEqual(Array.from({ length: head - asOf.seq }, (_, i) => asOf.seq + 1 + i));
    const snapshot = items.find((i) => i.kind === 'live.snapshot');
    expect(snapshot?.kind === 'live.snapshot' ? snapshot.asOf.seq : -1).toBeLessThanOrEqual(head);
  });

  it('L06 AC 47: a cursor beyond last_seq gets resync', async () => {
    const asOf = service.messagesList({ conversationId, limit: 50 }).asOf;
    const items = await drain(open({ sessionId: asOf.sessionId, seq: asOf.seq + 100 }));
    expect(items[0]).toEqual({ kind: 'resync', head: asOf });
  });

  it('crosses a clear: remaining events, session.switched, then the new session', async () => {
    const asOf = service.messagesList({ conversationId, limit: 50 }).asOf;
    const stream = open(asOf);
    await drain(stream);
    const cleared = service.clear(conversationId, 'local-desktop').value.sessionId;
    h.send(conversationId, 'new');
    const items = await more(stream);
    const switched = items.find((i) => i.kind === 'session.switched');
    expect(switched).toMatchObject({
      fromSessionId: asOf.sessionId,
      toSessionId: cleared,
      reason: 'clear',
    });
    const after = items.slice(items.indexOf(switched as SessionStreamItem) + 1);
    expect(
      after
        .filter((i) => i.kind === 'event')
        .every((i) => i.kind === 'event' && i.sessionId === cleared),
    ).toBe(true);
    // A resubscriber holding the old session's cursor is moved over the same way.
    const late = await drain(open(asOf));
    expect(late.some((i) => i.kind === 'session.switched')).toBe(true);
  });

  it('adv-m3 engine #16: a switch reached after more than one page of the new session crosses every event', async () => {
    // The switch item is held back until the new session already has 600 events in the log (the
    // order a hub may deliver them in): the crossing must read past the first page of 500.
    const hub = h.ctx.hub;
    const subscribe = hub.subscribe.bind(hub);
    const held: LiveItem[] = [];
    let deliver: ((items: readonly LiveItem[]) => void) | undefined;
    hub.subscribe = (id, listener) =>
      subscribe(id, (items) => {
        deliver = listener;
        held.push(...items.filter((i) => i.kind === 'session.switched'));
        const rest = items.filter((i) => i.kind !== 'session.switched');
        if (rest.length > 0) listener(rest);
      });
    const asOf = service.messagesList({ conversationId, limit: 50 }).asOf;
    const stream = open(asOf);
    await drain(stream);
    const cleared = service.clear(conversationId, 'local-desktop').value.sessionId;
    h.db.write((tx) => {
      for (let i = 0; i < 600; i += 1) {
        h.ctx.log.append(tx, cleared, {
          type: 'queue.continued',
          principal: 'system',
          payload: {},
        });
      }
    });
    await more(stream);
    deliver?.(held.splice(0));
    const items = await more(stream);
    const seqs = items.flatMap((i) =>
      i.kind === 'event' && i.sessionId === cleared ? [i.seq] : [],
    );
    const head = h.ctx.log.lastSeq(cleared);
    expect(head).toBeGreaterThan(600);
    expect(seqs).toEqual(Array.from({ length: head }, (_, i) => i + 1));
  });

  it('sends a heartbeat after 15 s without items', async () => {
    const stream = open(service.messagesList({ conversationId, limit: 50 }).asOf);
    await drain(stream);
    h.clock.advance(15_000);
    expect((await more(stream)).map((i) => i.kind)).toEqual(['heartbeat']);
  });

  it('streams.ack: an acknowledged { sessionId, seq } frees the credit of the items up to it, across a clear', async () => {
    const window = ackingCredit(6);
    const asOf = service.messagesList({ conversationId, limit: 50 }).asOf;
    const stream = open(asOf, window.credit);
    const c = client();
    c.apply(await drain(stream));
    expect(window.unacked()).toBe(1);
    // The client acknowledges the last cursor it applied: everything sent up to it is freed.
    expect(window.ack(c.cursor)).toBe(true);
    expect(window.unacked()).toBe(0);
    // A seq restarts at a clear; positions do not, so the ack maps through the stream's marks.
    const cleared = service.clear(conversationId, 'local-desktop').value.sessionId;
    h.send(conversationId, 'two');
    const items = await more(stream);
    c.apply(items);
    expect(items.some((i) => i.kind === 'session.switched')).toBe(true);
    expect(c.cursor?.sessionId).toBe(cleared);
    expect(window.unacked()).toBeGreaterThan(0);
    expect(window.ack(c.cursor)).toBe(true);
    expect(window.unacked()).toBe(0);
    // An old cursor acknowledges nothing more; a malformed one is refused.
    expect(window.ack(asOf)).toBe(true);
    expect(window.ack(3)).toBe(false);
  });

  it('streams.ack: deltas after the last acknowledged cursor stay counted until a later cursor is acknowledged', async () => {
    const window = ackingCredit(1_000);
    const { runId } = h.send(conversationId, 'q');
    const stream = open(service.messagesList({ conversationId, limit: 50 }).asOf, window.credit);
    const c = client();
    c.apply(await drain(stream));
    const messageId = h.core.writer.startAgentMessage(runId, agentId);
    c.apply(await more(stream));
    window.ack(c.cursor);
    const before = window.unacked();
    h.core.writer.delta(messageId, 'text', 'hello ');
    h.ctx.hub.flush();
    c.apply(await more(stream));
    expect(window.unacked()).toBeGreaterThan(before);
    window.ack(c.cursor);
    expect(window.unacked()).toBeGreaterThan(0);
    h.core.writer.complete(messageId, 'complete');
    c.apply(await more(stream));
    window.ack(c.cursor);
    expect(window.unacked()).toBe(0);
  });
});

/** A credit window like `api`'s: counts sent positions, frees them on an acknowledged cursor. */
function ackingCredit(items: number) {
  let sent: number[] = [];
  let map: ((cursor: unknown) => number | undefined) | undefined;
  const credit: EventsCredit = {
    exhausted: () => sent.length >= items,
    sent: (position) => void sent.push(position),
    mapCursor: (fn) => void (map = fn),
  };
  return {
    credit,
    unacked: () => sent.length,
    ack(cursor: unknown): boolean {
      const at = map?.(cursor);
      if (at === undefined) return false;
      sent = sent.filter((p) => p > at);
      return true;
    },
  };
}
