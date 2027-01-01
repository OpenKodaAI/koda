import { describe, expect, it } from 'vitest';
import { createStreamRegistry } from './streams';

describe('stream registry acks (L01 §5.7)', () => {
  it('a stream owner maps its own cursors to positions; the default stays numeric', () => {
    const registry = createStreamRegistry();
    const feed = registry.open({
      principal: 'local-desktop',
      clientId: 'c1',
      path: 'feed.changes',
      streamId: 'feed-stream-01',
    });
    feed.credit.sent(1, 10);
    registry.ack('c1', 'feed-stream-01', 1);
    expect(feed.credit.acked()).toBe(1);
    expect(() => registry.ack('c1', 'feed-stream-01', { sessionId: 'x', seq: 1 })).toThrow();

    const events = registry.open({
      principal: 'local-desktop',
      clientId: 'c1',
      path: 'sessions.events',
      streamId: 'events-stream-01',
    });
    events.credit.mapCursor((cursor) =>
      typeof cursor === 'object' && cursor !== null && 'seq' in cursor ? 2 : undefined,
    );
    events.credit.sent(1, 10);
    events.credit.sent(2, 10);
    events.credit.sent(3, 10);
    const full = feed.credit.room().items;
    expect(events.credit.room().items).toBe(full - 3);
    registry.ack('c1', 'events-stream-01', { sessionId: 'ses_x', seq: 9 });
    expect(events.credit.acked()).toBe(2);
    expect(events.credit.room().items).toBe(full - 1);
    expect(() => registry.ack('c1', 'events-stream-01', 5)).toThrow();
  });
});
