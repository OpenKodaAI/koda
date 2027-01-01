import { KodaError, type KodaErrorCode } from '@koda/contracts/errors';
import type { Timers } from '../transport/types';

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** A 26-character Crockford ULID body for `n` (deterministic; the mock has no randomness). */
export function mockUlid(n: number): string {
  let body = '';
  let rest = Math.max(0, Math.floor(n));
  for (let i = 0; i < 16; i += 1) {
    body = CROCKFORD[rest % 32] + body;
    rest = Math.floor(rest / 32);
  }
  return `01JM0CK000${body}`;
}

/** FNV-1a, used to give fixture slugs (`nova`, `dm-nova`) stable ULIDs. */
function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

/** `<prefix>_<ULID>` for a fixture slug; the same slug always maps to the same id. */
export function fixtureId<P extends string>(prefix: P, slug: string): `${P}_${string}` {
  return `${prefix}_${mockUlid(hash(slug) * 64 + (hash(`${slug}#`) % 64))}`;
}

/** One stored change, as `feed.changes` serves it (L01 §3.4). */
export interface MockChange {
  seq: number;
  topic: string;
  entityId: string | null;
  op: 'upsert' | 'delete' | 'invalidate';
}

/** Feed ring size: older positions are pruned and a resume from them gets `resync`. */
export const MOCK_FEED_RING = 50_000;

/**
 * Shared state of one mock Core: its clock, ids, change log and idempotency store. Handlers take
 * time from `now()` (frozen at start under `?live=off`), never from `Date`.
 */
export class MockKernel {
  readonly startedAt: number;
  private nextId = 1_000;
  private seq = 0;
  private readonly log: MockChange[] = [];
  /** Positions at or below this were dropped from the ring. */
  private prunedTo = 0;
  private readonly changeListeners = new Set<() => void>();
  private readonly idempotent = new Map<string, unknown>();

  constructor(
    readonly timers: Timers,
    private readonly live: boolean,
  ) {
    this.startedAt = timers.now();
  }

  now(): number {
    return this.live ? this.timers.now() : this.startedAt;
  }

  iso(): string {
    return new Date(this.now()).toISOString();
  }

  newId<P extends string>(prefix: P): `${P}_${string}` {
    this.nextId += 1;
    return `${prefix}_${mockUlid(this.nextId)}`;
  }

  get head(): number {
    return this.seq;
  }

  /** The oldest position a subscriber may resume from without `resync`. */
  get floor(): number {
    return this.prunedTo;
  }

  /** Drops the log up to `seq` (ring overflow, or a test simulating feed retention). */
  prune(seq: number): void {
    const cut = Math.min(seq, this.seq);
    while (this.log.length > 0 && (this.log[0]?.seq ?? Infinity) <= cut) this.log.shift();
    this.prunedTo = Math.max(this.prunedTo, cut);
  }

  /** Appends one change and returns its `seq` (the command's `changeSeq`). */
  change(topic: string, entityId: string | null, op: MockChange['op'] = 'upsert'): number {
    this.seq += 1;
    this.log.push({ seq: this.seq, topic, entityId, op });
    if (this.log.length > MOCK_FEED_RING) this.prune(this.seq - MOCK_FEED_RING);
    for (const listener of [...this.changeListeners]) listener();
    return this.seq;
  }

  changesAfter(after: number): MockChange[] {
    return this.log.filter((item) => item.seq > after);
  }

  onChange(listener: () => void): () => void {
    this.changeListeners.add(listener);
    return () => this.changeListeners.delete(listener);
  }

  private readonly writes = new Map<
    string,
    { fingerprint: string; reply: Promise<unknown>; until: number }
  >();
  writeOnce(key: string, fingerprint: string, run: () => unknown) {
    const existing = this.writes.get(key);
    if (existing && this.now() < existing.until) {
      if (existing.fingerprint !== fingerprint) fail('idempotency.conflict');
      return existing.reply;
    }
    const reply = Promise.resolve()
      .then(run)
      .then((value) => structuredClone(value));
    this.writes.set(key, { reply, fingerprint, until: this.now() + 86_400_000 });
    void reply.catch(() => {
      if (this.writes.get(key)?.reply === reply) this.writes.delete(key);
    });
    return reply;
  }

  /** L01 §5.10: a repeated key returns the stored result and applies nothing. */
  once<T>(key: string | undefined, path: string, run: () => T): T {
    if (key === undefined) return run();
    const slot = `${path}\u0000${key}`;
    if (this.idempotent.has(slot)) return this.idempotent.get(slot) as T;
    const result = run();
    this.idempotent.set(slot, result);
    return result;
  }
}

export function fail(code: KodaErrorCode, detail?: string): never {
  throw new KodaError(code, detail === undefined ? {} : { detail });
}

/** Command result: the value and the `changeSeq` of its last change. */
export function result<T>(value: T, changeSeq: number): { value: T; changeSeq: number } {
  return { value, changeSeq };
}

/** Narrows an input to a record (inputs reach the mock unvalidated in the app). */
export function record(input: unknown): Record<string, unknown> {
  return typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {};
}

export function str(input: Record<string, unknown>, key: string): string {
  const value = input[key];
  if (typeof value !== 'string') fail('rpc.invalid_input', `${key} must be a string`);
  return value;
}

export function optionalKey(input: Record<string, unknown>): string | undefined {
  const key = input.idempotencyKey;
  return typeof key === 'string' ? key : undefined;
}
