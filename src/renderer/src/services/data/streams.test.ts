import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockCore, MOCK_FEED_LIMITS, type MockFeedFrame } from '../mock-core';
import { realTimers } from '../transport/types';
import { STREAM_TIMING, StreamRegistry, type StreamFrame } from './streams';

/** A server stream the test feeds frame by frame. */
class FakeStream implements AsyncIterator<unknown> {
  private queue: unknown[] = [];
  private waiting: ((result: IteratorResult<unknown>) => void) | undefined;

  push(frame: StreamFrame): void {
    if (this.waiting) {
      const resolve = this.waiting;
      this.waiting = undefined;
      resolve({ value: frame, done: false });
    } else this.queue.push(frame);
  }

  next(): Promise<IteratorResult<unknown>> {
    if (this.queue.length > 0) return Promise.resolve({ value: this.queue.shift(), done: false });
    return new Promise((resolve) => {
      this.waiting = resolve;
    });
  }

  return(): Promise<IteratorResult<unknown>> {
    return Promise.resolve({ value: undefined, done: true });
  }
}

function setup(
  refreshInput?: (path: string, input: Record<string, unknown>) => Record<string, unknown>,
) {
  const opened: { input: Record<string, unknown>; stream: FakeStream }[] = [];
  const acks: { streamId: string; cursor: unknown; at: number }[] = [];
  let ids = 0;
  const registry = new StreamRegistry({
    timers: realTimers,
    isReady: () => true,
    newStreamId: () => `stream-${(ids += 1).toString().padStart(4, '0')}`,
    seen: () => {},
    open: (_path, input) => {
      const stream = new FakeStream();
      opened.push({ input: input as Record<string, unknown>, stream });
      return Promise.resolve(stream);
    },
    ack: (streamId, cursor) => acks.push({ streamId, cursor, at: Date.now() }),
    ...(refreshInput ? { refreshInput } : {}),
  });
  const last = () => {
    const entry = opened.at(-1);
    if (!entry) throw new Error('no stream opened');
    return entry;
  };
  return { registry, opened, acks, last };
}

const items = (cursor: number): StreamFrame => ({
  type: 'items',
  items: [{ seq: cursor }],
  cursor,
});

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('streams (L30 §5.7)', () => {
  it('leaves no timer behind when the layer ends, also for a viewer that leaves after it', () => {
    const { registry } = setup();
    const leaveBefore = registry.subscribe('status.watch', { visible: true }, () => {});
    const leaveAfter = registry.subscribe('agents.live', {}, () => {});
    leaveBefore();
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    registry.dispose();
    leaveAfter();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['mcp.authFlow', 'integrations.connectFlow', 'mcp.runtimeJob'] as const)(
    'replays %s from the operation id after disconnect and when a viewer returns during grace',
    async (path) => {
      const { registry, opened, last } = setup();
      const key = path === 'mcp.runtimeJob' ? { jobId: 'job_1' } : { flowId: 'flow_1' };
      const off = registry.subscribe(path, key, () => {});
      last().stream.push(items(1));
      await vi.advanceTimersByTimeAsync(0);
      expect(registry.cursorOf(path, key)).toBe(1);
      registry.dropAll();
      registry.reopenAll();
      expect(last().input).toMatchObject(key);
      expect(last().input).not.toHaveProperty('after');
      off();
      last().stream.push(items(2));
      await vi.advanceTimersByTimeAsync(10);
      const resumed = vi.fn();
      const close = registry.subscribe(path, key, resumed);
      expect(opened).toHaveLength(3);
      expect(last().input).not.toHaveProperty('after');
      last().stream.push(items(3));
      await vi.advanceTimersByTimeAsync(0);
      expect(resumed).toHaveBeenCalledExactlyOnceWith(items(3));
      close();
    },
  );
  it('computes the input again on every open, so a reconnect sends the state of the moment (adv-m3 #20)', async () => {
    let visible = false;
    const { registry, opened } = setup((_path, input) => ({ ...input, visible }));
    registry.subscribe('status.watch', { clientId: 'win_1' }, () => {}, undefined);
    await vi.advanceTimersByTimeAsync(0);
    expect(opened[0]?.input).toMatchObject({ clientId: 'win_1', visible: false });
    visible = true;
    registry.reopenAll();
    await vi.advanceTimersByTimeAsync(0);
    expect(opened[1]?.input).toMatchObject({ clientId: 'win_1', visible: true });
  });

  it('L30 AC 34: acks within 250 ms of an applied frame', async () => {
    const { registry, acks, last } = setup();
    registry.subscribe('feed.changes', {}, () => {}, 0);
    await vi.advanceTimersByTimeAsync(0);
    last().stream.push(items(1));
    await vi.advanceTimersByTimeAsync(STREAM_TIMING.ackEveryMs - 1);
    expect(acks).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(acks).toEqual([expect.objectContaining({ cursor: 1 })]);
  });

  it('L30 AC 34: acks at once after 100 applied frames and on every heartbeat', async () => {
    const { registry, acks, last } = setup();
    registry.subscribe('feed.changes', {}, () => {}, 0);
    await vi.advanceTimersByTimeAsync(0);
    for (let cursor = 1; cursor <= STREAM_TIMING.ackEveryFrames; cursor += 1) {
      last().stream.push(items(cursor));
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(acks.map((ack) => ack.cursor)).toEqual([100]);
    last().stream.push({ type: 'heartbeat', at: new Date(0).toISOString() });
    await vi.advanceTimersByTimeAsync(0);
    expect(acks.map((ack) => ack.cursor)).toEqual([100, 100]);
  });

  it('L30 AC 34: a blocked apply step sends no ack; lagged re-subscribes from resumeAfter within 100 ms', async () => {
    const { registry, acks, opened, last } = setup();
    let unblock = () => {};
    const blocked = new Promise<void>((resolve) => {
      unblock = resolve;
    });
    const applied: number[] = [];
    registry.subscribe(
      'feed.changes',
      {},
      async (frame) => {
        if (frame.type !== 'items') return;
        await blocked;
        applied.push(frame.cursor as number);
      },
      0,
    );
    await vi.advanceTimersByTimeAsync(0);
    const first = last().stream;
    first.push(items(1));
    first.push({ type: 'lagged', resumeAfter: 0 });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(acks).toHaveLength(0);
    unblock();
    await vi.advanceTimersByTimeAsync(100);
    expect(applied).toEqual([1]);
    expect(opened).toHaveLength(2);
    expect(opened[1]?.input['after']).toBe(0);
  });

  it('resumes from the last cursor after a reconnect and shares one stream per input', async () => {
    const { registry, opened, last } = setup();
    const offA = registry.subscribe('feed.changes', {}, () => {}, 5);
    const offB = registry.subscribe('feed.changes', {}, () => {}, 5);
    await vi.advanceTimersByTimeAsync(0);
    expect(opened).toHaveLength(1);
    expect(opened[0]?.input['after']).toBe(5);
    last().stream.push(items(9));
    await vi.advanceTimersByTimeAsync(0);
    registry.dropAll();
    registry.reopenAll();
    await vi.advanceTimersByTimeAsync(0);
    expect(opened).toHaveLength(2);
    expect(opened[1]?.input['after']).toBe(9);
    offA();
    offB();
  });

  it('closes 10 s after the last subscriber leaves, not before', async () => {
    const { registry, opened } = setup();
    const off = registry.subscribe('feed.changes', {}, () => {}, 0);
    await vi.advanceTimersByTimeAsync(0);
    off();
    await vi.advanceTimersByTimeAsync(STREAM_TIMING.closeAfterMs - 1);
    registry.subscribe('feed.changes', {}, () => {}, 0);
    await vi.advanceTimersByTimeAsync(STREAM_TIMING.closeAfterMs * 2);
    expect(opened).toHaveLength(1);
  });

  it('re-opens a stream that sent nothing for 45 s', async () => {
    const { registry, opened } = setup();
    registry.subscribe('feed.changes', {}, () => {}, 0);
    await vi.advanceTimersByTimeAsync(STREAM_TIMING.deadAfterMs + 1);
    expect(opened).toHaveLength(2);
  });

  it('L27 AC 4: keeps no timer while the window is hidden, and looks when it is visible again', async () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    const turn = (value: boolean) => {
      hidden.mockReturnValue(value);
      document.dispatchEvent(new Event('visibilitychange'));
    };
    const { registry, opened } = setup();
    registry.subscribe('feed.changes', {}, () => {}, 0);
    await vi.advanceTimersByTimeAsync(STREAM_TIMING.deadAfterMs * 3);
    expect(vi.getTimerCount()).toBe(0);
    expect(opened).toHaveLength(1);
    turn(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(opened).toHaveLength(2);
    turn(true);
    expect(vi.getTimerCount()).toBe(0);
    hidden.mockRestore();
  });

  it('L27 AC 4, R5680: a hidden window answers a heartbeat only when something waits for an ack', async () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    const { registry, acks, last } = setup();
    registry.subscribe('feed.changes', {}, () => {}, 0);
    await vi.advanceTimersByTimeAsync(0);
    const heartbeat = async () => {
      last().stream.push({ type: 'heartbeat', at: new Date(0).toISOString() });
      await vi.advanceTimersByTimeAsync(0);
    };
    // Each ack is a call, and a call has a timer for the time that it may take.
    await heartbeat();
    expect(acks).toHaveLength(0);
    last().stream.push(items(1));
    await heartbeat();
    expect(acks.map((ack) => ack.cursor)).toEqual([1]);
    await heartbeat();
    expect(acks).toHaveLength(1);
    // Visible again, the next one repairs an ack that was lost.
    hidden.mockRestore();
    await heartbeat();
    expect(acks.map((ack) => ack.cursor)).toEqual([1, 1]);
  });
});

describe('mock feed credit (L01 §5.7, L30 §5.2)', () => {
  it('L30 AC 34: sends at most 2 000 unacknowledged items, then resync; acknowledged items free credit', async () => {
    const core = createMockCore({ params: new URLSearchParams('live=off') });
    for (let i = 0; i < 3_000; i += 1) core.kernel.change('agents', `agt_${i}`);
    const stalled = core.feed.changes({ after: 0, streamId: 'stalled-01' });
    let sent = 0;
    let last: MockFeedFrame | undefined;
    for (;;) {
      const next = await stalled.next();
      if (next.done) break;
      last = next.value;
      if (last.type === 'items') sent += last.items.length;
      if (last.type === 'resync') break;
    }
    expect(sent).toBeLessThanOrEqual(MOCK_FEED_LIMITS.bufferItems);
    expect(last?.type).toBe('resync');

    const acked = core.feed.changes({ after: 0, streamId: 'acked-0001' });
    let cursor = 0;
    while (cursor < 3_000) {
      const next = await acked.next();
      if (next.done || next.value.type !== 'items') throw new Error('expected items');
      cursor = next.value.cursor;
      core.feed.ack('acked-0001', cursor);
    }
    expect(cursor).toBe(3_000);
    await acked.return();
  });
});

describe('Code stream delivery', () => {
  it('L20 AC 17 / L30 AC 34: resumes the applied cursor on reconnect, but a new terminal needs the full screen', async () => {
    const { registry, acks, last } = setup();
    const key = { id: 'term' };
    let applied: () => void = () => undefined;
    const close = registry.subscribe(
      'code.attachTerminal',
      key,
      () =>
        new Promise<void>((resolve) => {
          applied = resolve;
        }),
    );
    last().stream.push({
      type: 'snapshot',
      cursor: 9,
      value: { kind: 'snapshot', seq: 9, data: 'ready' },
    });
    await vi.advanceTimersByTimeAsync(300);
    expect(acks).toHaveLength(0);
    applied();
    await vi.advanceTimersByTimeAsync(300);
    expect(acks.map((row) => row.cursor)).toEqual([9]);
    registry.dropAll();
    registry.reopenAll();
    expect(last().input).toMatchObject({ after: 9 });
    close();
    const remove = registry.subscribe('code.attachTerminal', key, vi.fn());
    await vi.advanceTimersByTimeAsync(1);
    expect(last().input).not.toHaveProperty('after');
    remove();
    await vi.advanceTimersByTimeAsync(STREAM_TIMING.closeAfterMs);
    expect(registry.cursorOf('code.attachTerminal', key)).toBeUndefined();
  });
  it('L20 §5.11: handles a raw byte cursor, a log replacement and a new viewer within grace', async () => {
    const { registry, last } = setup();
    const key = { jobId: 'job' };
    const close = registry.subscribe('code.jobLog', key, vi.fn());
    last().stream.push({ type: 'items', items: [{ offset: 0, text: 'é' }], cursor: 8 });
    await vi.advanceTimersByTimeAsync(1);
    registry.dropAll();
    registry.reopenAll();
    expect(last().input).toMatchObject({ after: 8 });
    last().stream.push({ type: 'resync', head: 0 });
    await vi.advanceTimersByTimeAsync(1);
    expect(last().input).toMatchObject({ after: 0 });
    close();
    const remove = registry.subscribe('code.jobLog', key, vi.fn());
    await vi.advanceTimersByTimeAsync(1);
    expect(last().input).not.toHaveProperty('after');
    remove();
  });
  it('L20 AC 15: explanation has no after and clears the display before replay', async () => {
    const { registry, last } = setup();
    const reader = vi.fn();
    registry.subscribe('code.explanation', { explanationId: 'abc' }, reader);
    last().stream.push(items(1));
    await vi.advanceTimersByTimeAsync(1);
    registry.dropAll();
    registry.reopenAll();
    await vi.advanceTimersByTimeAsync(1);
    expect(last().input).not.toHaveProperty('after');
    expect(reader).toHaveBeenLastCalledWith({ type: 'resync', head: 0 });
  });
  it('L30 §5.7: an unavailable Code stream reports an end without an idle retry loop', async () => {
    const open = vi.fn(async () => {
      throw { code: 'rpc.not_found' };
    });
    const registry = new StreamRegistry({
      timers: realTimers,
      isReady: () => true,
      newStreamId: () => 'stream-1',
      ack: vi.fn(),
      seen: vi.fn(),
      open,
    });
    const reader = vi.fn();
    registry.subscribe('code.jobLog', { jobId: 'x' }, reader);
    await vi.advanceTimersByTimeAsync(60000);
    expect(open).toHaveBeenCalledOnce();
    expect(reader).toHaveBeenCalledWith({ type: 'end', reason: 'unavailable' });
  });
});

describe('streams of pictures (L23 §3.1)', () => {
  it.each(['computer.live', 'computer.takeover.view'] as const)(
    'L23 §9: %s closes with its last viewer and never sends a cursor back',
    async (path) => {
      const { registry, opened, last } = setup();
      const input = { computerSessionId: 'cus_1' };
      const off = registry.subscribe(path, input, () => {});
      last().stream.push(items(3));
      await vi.advanceTimersByTimeAsync(0);
      registry.reopenAll();
      expect(opened).toHaveLength(2);
      expect(last().input).not.toHaveProperty('after');
      off();
      expect(registry.cursorOf(path, input)).toBeUndefined();
      registry.reopenAll();
      expect(opened).toHaveLength(2);
    },
  );
});
