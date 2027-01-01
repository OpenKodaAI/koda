import { describe, expect, it, vi } from 'vitest';
import { itemFrame, type StreamFrame } from './streams';
import { createHarness } from './test-harness';

const cursor = { sessionId: 'ses_a', seq: 3 };

describe('M3 stream items as frames (L06 §3.3, L10 §3.3, L22 §3.2)', () => {
  it('reads a sessions.events event by its own cursor, even though it carries a `type`', () => {
    const item = { kind: 'event', sessionId: 'ses_a', seq: 4, type: 'run.started', payload: {} };
    expect(itemFrame('sessions.events', item, cursor)).toEqual({
      type: 'items',
      items: [item],
      cursor: { sessionId: 'ses_a', seq: 4 },
    });
  });

  it('keeps the cursor on a delta and moves it on a snapshot or a switch', () => {
    const delta = { kind: 'delta', messageId: 'msg_a', offset: 0, text: 'x' };
    expect(itemFrame('sessions.events', delta, cursor)).toMatchObject({ cursor });
    const snapshot = { kind: 'live.snapshot', asOf: { sessionId: 'ses_a', seq: 9 } };
    expect(itemFrame('sessions.events', snapshot, cursor)).toMatchObject({
      cursor: { sessionId: 'ses_a', seq: 9 },
    });
    const switched = { kind: 'session.switched', toSessionId: 'ses_b' };
    expect(itemFrame('sessions.events', switched, cursor)).toMatchObject({
      cursor: { sessionId: 'ses_b', seq: 0 },
    });
  });

  it('turns lagged, resync and heartbeat items into their frames', () => {
    expect(itemFrame('sessions.events', { kind: 'lagged', resumeAfter: cursor }, null)).toEqual({
      type: 'lagged',
      resumeAfter: cursor,
    });
    expect(itemFrame('sessions.events', { kind: 'resync', head: cursor }, null)).toEqual({
      type: 'resync',
      head: cursor,
    });
    expect(itemFrame('sessions.events', { kind: 'heartbeat', at: 'now' }, null)).toEqual({
      type: 'heartbeat',
      at: 'now',
    });
  });

  it('agents.live resumes from the item seq; status.watch is a latest-value snapshot', () => {
    expect(itemFrame('agents.live', { seq: 7, agentId: 'agt_a' }, 2)).toMatchObject({
      type: 'items',
      cursor: 7,
    });
    expect(itemFrame('status.watch', { seq: 5, full: {} }, 2)).toEqual({
      type: 'snapshot',
      value: { seq: 5, full: {} },
      cursor: 5,
    });
  });

  it('the output of a job goes on after the bytes that came', () => {
    const chunk = { kind: 'chunk', offset: 10, text: 'olá' };
    expect(itemFrame('shellJobs.output', chunk, 10)).toEqual({
      type: 'items',
      items: [chunk],
      cursor: 14,
    });
    const exit = { kind: 'exited', exitCode: 0, status: 'exited' };
    expect(itemFrame('shellJobs.output', exit, 14)).toMatchObject({ cursor: 14 });
  });

  it('passes L01 frames of the other streams through unchanged', () => {
    const frame = { type: 'heartbeat', at: 'now' };
    expect(itemFrame('jobs.watch', frame, null)).toBe(frame);
  });
});

describe('streams subscribed before the first boot (L30 §5.7)', () => {
  it('open once the Core is ready', async () => {
    vi.useFakeTimers();
    try {
      const h = createHarness({ target: 'web', params: 'live=on', closed: true });
      const frames: StreamFrame[] = [];
      h.layer.subscribeStream('agents.live', {}, (frame) => {
        frames.push(frame);
      });
      h.transport.open(h.client, 1);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(h.callsTo('agents.live')).toHaveLength(1);
      expect(frames.some((frame) => frame.type === 'items')).toBe(true);
      h.core.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});
