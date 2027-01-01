import type { StreamPath } from '../procedures';
import type { Timers } from '../transport/types';
import { stableJson } from './keys';
import { Watchdog } from './watchdog';

/** The L01 §3.4 frame union, as the renderer reads it. */
export type StreamFrame =
  | { type: 'items'; items: unknown[]; cursor: unknown }
  | { type: 'snapshot'; value: unknown; cursor: unknown }
  | { type: 'lagged'; resumeAfter: unknown }
  | { type: 'resync'; head: unknown }
  | { type: 'heartbeat'; at: string }
  | { type: 'end'; reason: string };

/** A subscriber hands each frame to its store; a returned promise means "not applied yet". */
export type FrameHandler = (frame: StreamFrame) => void | Promise<void>;

/** L30 §5.7 / L01 §5.7 numbers. */
export const STREAM_TIMING = {
  closeAfterMs: 10_000,
  ackEveryMs: 250,
  ackEveryFrames: 100,
  deadAfterMs: 45_000,
  laggedResubscribeMs: 0,
} as const;

/** Latest-value streams send no ack (L30 §5.7). */
const NO_ACK: ReadonlySet<string> = new Set(['status.watch']);

// Operation histories are replayed by the Core. Their cursors are acknowledgement-only.
const REPLAY: ReadonlySet<StreamPath> = new Set<StreamPath>([
  'mcp.authFlow',
  'mcp.runtimeJob',
  'integrations.connectFlow',
  'code.explanation',
  'hosts.job',
]);

/**
 * Pictures of a page or of the screen (L23 §3.1). Only the newest one counts, so a cursor is never
 * sent back, and the stream closes with its last viewer: nothing is drawn that nobody sees.
 */
const PICTURES: ReadonlySet<StreamPath> = new Set<StreamPath>([
  'computer.live',
  'computer.takeover.view',
]);

/**
 * A log that a viewer builds from the start and that ends. Each viewer that opens it reads it whole;
 * one that is there already goes on from its cursor after a reconnect.
 */
const isLog = (path: StreamPath) => path.startsWith('code.') || path === 'shellJobs.output';

const encoder = new TextEncoder();

function isNotServed(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && 'code' in error && error.code === 'rpc.not_found'
  );
}

/** The stream opens again after the next hello. */
function linkDropped(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'core.unavailable'
  );
}

function isFrame(value: unknown): value is StreamFrame {
  return typeof value === 'object' && value !== null && 'type' in value;
}

/**
 * The M3 streams yield their items, not L01 frames (L06 §3.3, L10 §3.3, L22 §3.2): each item is
 * read as the frame it stands for, so cursors, acks, `lagged` and `resync` work the same way.
 * `sessions.events` resumes from `{ sessionId, seq }` (deltas leave it unchanged), `agents.live`
 * from the item's `seq`, and `status.watch` is a latest-value stream (`snapshot`).
 */
export function itemFrame(path: StreamPath, item: unknown, cursor: unknown): StreamFrame {
  const row = (typeof item === 'object' && item !== null ? item : {}) as Record<string, unknown>;
  if (path === 'status.watch') return { type: 'snapshot', value: item, cursor: row['seq'] };
  if (path === 'agents.live') return { type: 'items', items: [item], cursor: row['seq'] };
  if (path === 'shellJobs.output' && row['kind'] === 'chunk') {
    const end = Number(row['offset']) + encoder.encode(String(row['text'])).length;
    return { type: 'items', items: [item], cursor: end };
  }
  // Session events carry their own `type` (`run.started`…), so only other streams send frames.
  if (path !== 'sessions.events') {
    return isFrame(item) ? item : { type: 'items', items: [item], cursor };
  }
  switch (row['kind']) {
    case 'lagged':
      return { type: 'lagged', resumeAfter: row['resumeAfter'] };
    case 'resync':
      return { type: 'resync', head: row['head'] };
    case 'heartbeat':
      return { type: 'heartbeat', at: String(row['at']) };
    case 'event':
      return {
        type: 'items',
        items: [item],
        cursor: { sessionId: row['sessionId'], seq: row['seq'] },
      };
    case 'live.snapshot':
      return { type: 'items', items: [item], cursor: row['asOf'] };
    case 'session.switched':
      return { type: 'items', items: [item], cursor: { sessionId: row['toSessionId'], seq: 0 } };
    default:
      return { type: 'items', items: [item], cursor };
  }
}

export interface StreamHost {
  timers: Timers;
  isReady(): boolean;
  newStreamId(): string;
  open(path: StreamPath, input: unknown, signal: AbortSignal): Promise<AsyncIterator<unknown>>;
  ack(streamId: string, cursor: unknown): void;
  /** Called on every frame received (connection `lastSeenAt`). */
  seen(): void;
  /**
   * The input of a stream the moment it opens or re-opens (L30 §5.7): a stream whose input holds
   * the state of the window (`status.watch` visible/focused) sends the current one after a
   * reconnect, not the one it was subscribed with.
   */
  refreshInput?(path: StreamPath, input: Record<string, unknown>): Record<string, unknown>;
}

interface Shared {
  key: string;
  path: StreamPath;
  input: Record<string, unknown>;
  handlers: Set<FrameHandler>;
  cursor: unknown;
  streamId: string | undefined;
  controller: AbortController | undefined;
  generation: number;
  closeTimer: unknown;
  watchdog: Watchdog;
  ackTimer: unknown;
  framesSinceAck: number;
  pendingAck: unknown;
  ended: boolean;
}

/**
 * Shared, ref-counted stream subscriptions (L30 §5.7): one server stream per
 * `(path, stableJson(input))`, closed 10 s after the last subscriber leaves, resumed with its last
 * cursor after a reconnect, re-subscribed from `resumeAfter` on `lagged`, and acknowledged with
 * `streams.ack` at most every 250 ms or 100 applied frames, and on every heartbeat.
 */
export class StreamRegistry {
  private readonly streams = new Map<string, Shared>();
  private disposed = false;

  constructor(private readonly host: StreamHost) {}

  /** `initialCursor` is where a new shared stream starts (the feed: the boot's `changeSeqHead`). */
  subscribe(
    path: StreamPath,
    input: Record<string, unknown>,
    handler: FrameHandler,
    initialCursor?: unknown,
  ): () => void {
    const key = `${path}\u0000${stableJson(input)}`;
    let shared = this.streams.get(key);
    // A remounted viewport has no xterm screen or log buffer. An already mounted
    // viewport can use its applied cursor after a transport reconnect.
    const freshViewer = isLog(path) && !!shared;
    if (!shared) {
      shared = {
        key,
        path,
        input,
        handlers: new Set(),
        cursor: initialCursor ?? input['after'],
        streamId: undefined,
        controller: undefined,
        generation: 0,
        closeTimer: undefined,
        watchdog: new Watchdog(this.host.timers, STREAM_TIMING.deadAfterMs, () => {
          const dead = this.streams.get(key);
          if (dead && this.host.isReady()) this.start(dead);
        }),
        ackTimer: undefined,
        framesSinceAck: 0,
        pendingAck: undefined,
        ended: false,
      };
      this.streams.set(key, shared);
    }
    const stream = shared;
    if (stream.closeTimer !== undefined) this.host.timers.clearTimeout(stream.closeTimer);
    stream.closeTimer = undefined;
    const returning = freshViewer || (REPLAY.has(path) && stream.handlers.size === 0);
    if (freshViewer) stream.cursor = initialCursor ?? input['after'];
    stream.handlers.add(handler);
    if (returning) stream.ended = false;
    if ((!stream.controller || returning) && this.host.isReady()) this.start(stream, freshViewer);
    return () => {
      stream.handlers.delete(handler);
      if (this.disposed || stream.handlers.size > 0) return;
      if (PICTURES.has(path)) {
        this.close(stream);
        return;
      }
      stream.closeTimer = this.host.timers.setTimeout(
        () => this.close(stream),
        STREAM_TIMING.closeAfterMs,
      );
    };
  }

  /** The cursor a stream resumes from (tests, resync). */
  cursorOf(path: StreamPath, input: Record<string, unknown>): unknown {
    return this.streams.get(`${path}\u0000${stableJson(input)}`)?.cursor;
  }

  /** Moves a stream's cursor (the feed after a resync or a rewound hello, L30 §5.5). */
  setCursor(path: StreamPath, input: Record<string, unknown>, cursor: unknown): void {
    const stream = this.streams.get(`${path}\u0000${stableJson(input)}`);
    if (stream) stream.cursor = cursor;
  }

  /** After hello: re-open every active stream with its cursor (L30 §5.5 step 3). */
  reopenAll(): void {
    for (const stream of this.streams.values()) {
      if (stream.handlers.size > 0 && !stream.ended) this.start(stream);
    }
  }

  /** After the first boot: open the streams subscribed while the connection was not ready. */
  startPending(): void {
    for (const stream of this.streams.values()) {
      if (stream.handlers.size > 0 && !stream.ended && !stream.controller) this.start(stream);
    }
  }

  /** The link dropped: forget the server side (the iterators already failed). */
  dropAll(): void {
    for (const stream of this.streams.values()) this.stop(stream);
  }

  /** The layer ends. A viewer may still leave after it, and that starts nothing any more. */
  dispose(): void {
    this.disposed = true;
    this.dropAll();
    for (const { closeTimer } of this.streams.values())
      if (closeTimer !== undefined) this.host.timers.clearTimeout(closeTimer);
    this.streams.clear();
  }

  private start(stream: Shared, freshViewer = false): void {
    this.stop(stream);
    const generation = ++stream.generation;
    const controller = new AbortController();
    stream.controller = controller;
    const streamId = this.host.newStreamId();
    stream.streamId = streamId;
    const input = {
      ...(this.host.refreshInput?.(stream.path, stream.input) ?? stream.input),
      streamId,
      ...(stream.cursor === undefined || REPLAY.has(stream.path) || PICTURES.has(stream.path)
        ? {}
        : { after: stream.cursor }),
    };
    stream.watchdog.seen();
    const replay = stream.path === 'code.explanation' && stream.cursor !== undefined;
    void this.pump(stream, generation, input, controller.signal, freshViewer || replay);
  }

  private async pump(
    stream: Shared,
    generation: number,
    input: unknown,
    signal: AbortSignal,
    reset: boolean,
  ): Promise<void> {
    const log = isLog(stream.path);
    try {
      if (reset) await this.deliver(stream, { type: 'resync', head: 0 });
      if (signal.aborted) return;
      const iterator = await this.host.open(stream.path, input, signal);
      for (;;) {
        if (signal.aborted) {
          await iterator.return?.();
          return;
        }
        const next = await iterator.next();
        if (stream.generation !== generation) {
          await iterator.return?.();
          return;
        }
        if (next.done) {
          if (log) await this.finishLog(stream, generation, 'completed');
          return;
        }
        if (log && !stream.handlers.size) return;
        this.host.seen();
        stream.watchdog.seen();
        const frame = itemFrame(stream.path, next.value, stream.cursor);
        await this.deliver(stream, frame);
        if (stream.generation !== generation) return;
        if (!this.afterFrame(stream, frame)) return;
      }
    } catch (error) {
      // The link dropped (core.unavailable) or the stream was aborted; reopenAll resumes it.
      // A stream the Core does not serve waits for the next hello instead of the watchdog.
      if (stream.generation !== generation) return;
      if (log)
        await this.finishLog(stream, generation, isNotServed(error) ? 'unavailable' : 'failed');
      else if (PICTURES.has(stream.path) && !linkDropped(error)) {
        const end = { type: 'end', reason: 'failed' } as const;
        await this.deliver(stream, end);
        if (stream.generation === generation) this.afterFrame(stream, end);
      } else if (isNotServed(error)) stream.watchdog.stop();
    }
  }

  private async finishLog(stream: Shared, generation: number, reason: string) {
    const end = { type: 'end', reason } as const;
    await this.deliver(stream, end);
    if (stream.generation === generation) this.afterFrame(stream, end);
  }

  private async deliver(stream: Shared, frame: StreamFrame): Promise<void> {
    const generation = stream.generation;
    for (const handler of [...stream.handlers]) {
      if (stream.generation !== generation) return;
      if (stream.handlers.has(handler)) await handler(frame);
    }
  }

  /** Cursor, ack and re-subscribe rules; false when the stream is over. */
  private afterFrame(stream: Shared, frame: StreamFrame): boolean {
    switch (frame.type) {
      case 'items':
      case 'snapshot':
        stream.cursor = frame.cursor;
        this.applied(stream, frame.cursor);
        return true;
      case 'heartbeat':
        // It repairs an ack that was lost. In a window that nobody sees the next frame does, or the
        // first heartbeat after it: each ack is a call with a timer (L27 B12, R5680).
        if (!document.hidden || stream.pendingAck !== undefined) this.flushAck(stream);
        return true;
      case 'lagged':
        stream.cursor = frame.resumeAfter;
        this.restartSoon(stream);
        return false;
      case 'resync':
        stream.cursor = stream.path === 'code.attachTerminal' ? undefined : frame.head;
        this.restartSoon(stream);
        return false;
      case 'end':
        stream.ended = frame.reason !== 'shutdown';
        this.stop(stream);
        return false;
    }
  }

  private restartSoon(stream: Shared): void {
    const generation = stream.generation;
    this.host.timers.setTimeout(() => {
      if (stream.generation === generation && stream.handlers.size > 0) this.start(stream);
    }, STREAM_TIMING.laggedResubscribeMs);
  }

  private applied(stream: Shared, cursor: unknown): void {
    if (NO_ACK.has(stream.path)) return;
    stream.pendingAck = cursor;
    stream.framesSinceAck += 1;
    if (stream.framesSinceAck >= STREAM_TIMING.ackEveryFrames) {
      this.flushAck(stream);
      return;
    }
    if (stream.ackTimer !== undefined) return;
    stream.ackTimer = this.host.timers.setTimeout(() => {
      stream.ackTimer = undefined;
      this.flushAck(stream);
    }, STREAM_TIMING.ackEveryMs);
  }

  private flushAck(stream: Shared): void {
    if (NO_ACK.has(stream.path) || !stream.streamId) return;
    if (stream.ackTimer !== undefined) this.host.timers.clearTimeout(stream.ackTimer);
    stream.ackTimer = undefined;
    const cursor = stream.pendingAck ?? stream.cursor;
    stream.framesSinceAck = 0;
    stream.pendingAck = undefined;
    if (cursor !== undefined) this.host.ack(stream.streamId, cursor);
  }

  private stop(stream: Shared): void {
    stream.generation += 1;
    stream.controller?.abort();
    stream.controller = undefined;
    stream.streamId = undefined;
    stream.watchdog.stop();
    if (stream.ackTimer !== undefined) this.host.timers.clearTimeout(stream.ackTimer);
    stream.ackTimer = undefined;
    stream.framesSinceAck = 0;
    stream.pendingAck = undefined;
  }

  private close(stream: Shared): void {
    stream.closeTimer = undefined;
    if (stream.handlers.size > 0) return;
    this.stop(stream);
    this.streams.delete(stream.key);
  }
}
