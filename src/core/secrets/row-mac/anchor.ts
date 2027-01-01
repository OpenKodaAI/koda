import type Database from 'better-sqlite3';
import { Buffer } from 'node:buffer';
import * as z from 'zod';
import { KodaError, isKodaError, type Clock } from '../../kernel';
import { openPacked, sealPacked, type RandomBytes } from '../crypto';
import type { SecretsHostBridge } from '../ports';
import type { Anchor, AnchorRead } from './types';

/**
 * The guardrail anchor (L03 §5.14 "Freshness"): `{ epoch, stateHash, pending?, reset? }`, kept
 * outside the rows. macOS: main's Keychain item through `vault.anchorRead/Write` (bridge, ≤ 2 s).
 * Elsewhere, and whenever main answers `unsupported`: the `kernel_meta` value `guardrail.anchor`,
 * AES-256-GCM under the data key with AAD `koda-anchor-v1|<instance.id>`, written in the same
 * transaction as the rows (in clear by a sealing step that runs while locked).
 */

export const ANCHOR_META_KEY = 'guardrail.anchor';
/** L03 §5.14: main has 2 s to answer an anchor call before the overlay / `anchor_unavailable`. */
export const ANCHOR_TIMEOUT_MS = 2_000;

const Hash = z.string().regex(/^[0-9a-f]{64}$/);
const Pending = z.strictObject({
  epoch: z.number().int().nonnegative(),
  stateHash: Hash,
  reset: z.string().min(1).max(64).optional(),
});
export const AnchorSchema = z.strictObject({
  v: z.literal(1),
  epoch: z.number().int().nonnegative(),
  stateHash: Hash,
  reset: z.string().min(1).max(64).optional(),
  pending: Pending.optional(),
});
const MetaValue = z.union([
  z.strictObject({ clear: AnchorSchema }),
  z.strictObject({ sealed: z.string().min(1).max(8_192), keyId: z.string().min(1).max(64) }),
]);

export interface AnchorStore {
  readonly kind: 'bridge' | 'meta';
  read(): Promise<AnchorRead>;
  /** Bridge only: fails `vault.locked` with `reason: 'anchor_unavailable'` after 2 s. */
  writeAsync(anchor: Anchor): Promise<void>;
  /** Meta only: in the caller's transaction; sealed under `key` when one is given. */
  writeTx(conn: Database.Database, anchor: Anchor, key?: { id: string; key: Buffer }): void;
}

export function anchorUnavailable(): KodaError {
  return new KodaError('vault.locked', { params: { reason: 'anchor_unavailable' } });
}

export function isAnchorUnavailable(error: unknown): boolean {
  return (
    isKodaError(error) &&
    error.code === 'vault.locked' &&
    error.messageRef.params?.reason === 'anchor_unavailable'
  );
}

function parseAnchor(text: string): Anchor | null {
  try {
    const parsed = AnchorSchema.safeParse(JSON.parse(text));
    return parsed.success ? (parsed.data as Anchor) : null;
  } catch {
    return null;
  }
}

/** `kernel_meta.instance.id` ('' when absent): the anchor's AAD and the Keychain item name. */
export function instanceIdOf(conn: Database.Database): string {
  const raw = conn.prepare("select value from kernel_meta where key = 'instance.id'").pluck().get();
  const id = typeof raw === 'string' ? (JSON.parse(raw) as unknown) : '';
  return typeof id === 'string' ? id : '';
}

function anchorAad(conn: Database.Database): string {
  return `koda-anchor-v1|${instanceIdOf(conn)}`;
}

export function metaAnchor(deps: {
  conn: Database.Database;
  keyFor(keyId: string): Buffer | undefined;
  random: RandomBytes;
}): AnchorStore {
  return {
    kind: 'meta',
    read() {
      const raw = deps.conn
        .prepare('select value from kernel_meta where key = ?')
        .pluck()
        .get(ANCHOR_META_KEY) as string | undefined;
      if (raw === undefined) return Promise.resolve({ status: 'missing' });
      return Promise.resolve(readMetaValue(deps.conn, raw, deps.keyFor));
    },
    writeAsync: () => Promise.reject(new KodaError('core.internal', { detail: 'meta anchor' })),
    writeTx(conn, anchor, key) {
      const value = key
        ? {
            sealed: sealPacked(
              key.key,
              Buffer.from(JSON.stringify(anchor), 'utf8'),
              anchorAad(conn),
              deps.random,
            ).toString('base64'),
            keyId: key.id,
          }
        : { clear: anchor };
      writeMetaAnchor(conn, JSON.stringify(value));
    },
  };
}

function readMetaValue(
  conn: Database.Database,
  raw: string,
  keyFor: (keyId: string) => Buffer | undefined,
): AnchorRead {
  let value: z.infer<typeof MetaValue>;
  try {
    const parsed = MetaValue.safeParse(JSON.parse(raw));
    if (!parsed.success) return { status: 'unreadable' };
    value = parsed.data;
  } catch {
    return { status: 'unreadable' };
  }
  if ('clear' in value) return { status: 'ok', anchor: value.clear as Anchor };
  const key = keyFor(value.keyId);
  if (!key) return { status: 'unreadable' };
  const plain = openPacked(key, Buffer.from(value.sealed, 'base64'), anchorAad(conn));
  const anchor = plain ? parseAnchor(plain.toString('utf8')) : null;
  return anchor ? { status: 'ok', anchor } : { status: 'unreadable' };
}

/** Writes the `kernel_meta` anchor value on any connection (sealing steps, legacy seal). */
export function writeMetaAnchor(conn: Database.Database, value: string): void {
  conn
    .prepare(
      `insert into kernel_meta (key, value, updated_at) values (?, ?, 0)
       on conflict (key) do update set value = excluded.value`,
    )
    .run(ANCHOR_META_KEY, value);
}

/** The clear `kernel_meta` value of a sealing step (re-sealed by the next signed write). */
export function clearAnchorValue(anchor: Anchor): string {
  return JSON.stringify({ clear: anchor });
}

/** Races `promise` against the fake-able clock. */
export function withTimeout<T>(clock: Clock, ms: number, promise: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const cancel = clock.setTimer(ms, () => reject(anchorUnavailable()));
    promise.then(
      (value) => {
        cancel();
        resolve(value);
      },
      (error: unknown) => {
        cancel();
        reject(error instanceof Error ? error : anchorUnavailable());
      },
    );
  });
}

export function bridgeAnchor(deps: {
  bridge: SecretsHostBridge;
  clock: Clock;
  instanceId: () => string;
}): AnchorStore {
  return {
    kind: 'bridge',
    async read() {
      try {
        const answer = await withTimeout(
          deps.clock,
          ANCHOR_TIMEOUT_MS,
          deps.bridge.call('vault.anchorRead', { instanceId: deps.instanceId() }),
        );
        if ('unsupported' in answer) return { status: 'unreadable' };
        if (answer.anchor === null) return { status: 'missing' };
        const anchor = parseAnchor(answer.anchor);
        return anchor ? { status: 'ok', anchor } : { status: 'unreadable' };
      } catch {
        return { status: 'unreadable' };
      }
    },
    async writeAsync(anchor) {
      let answer: { ok: true } | { unsupported: true };
      try {
        answer = await withTimeout(
          deps.clock,
          ANCHOR_TIMEOUT_MS,
          deps.bridge.call('vault.anchorWrite', {
            instanceId: deps.instanceId(),
            anchor: JSON.stringify(anchor),
          }),
        );
      } catch {
        throw anchorUnavailable();
      }
      if ('unsupported' in answer) throw anchorUnavailable();
    },
    writeTx() {
      throw new KodaError('core.internal', { detail: 'bridge anchor is not transactional' });
    },
  };
}

/**
 * Picks the anchor's home once (L03 §5.14): the Keychain bridge only on macOS when main answers
 * `vault.anchorRead` with something other than `unsupported`; otherwise `kernel_meta`.
 */
export async function resolveAnchorStore<T extends AnchorStore | undefined>(deps: {
  platform: string;
  bridge: SecretsHostBridge;
  clock: Clock;
  meta: T;
  instanceId: () => string;
}): Promise<AnchorStore | T> {
  if (deps.platform !== 'darwin') return deps.meta;
  try {
    const answer = await withTimeout(
      deps.clock,
      ANCHOR_TIMEOUT_MS,
      deps.bridge.call('vault.anchorRead', { instanceId: deps.instanceId() }),
    );
    return 'unsupported' in answer ? deps.meta : bridgeAnchor(deps);
  } catch (error) {
    // Headless on macOS has no main: the Core keeps the anchor itself.
    if (isKodaError(error) && error.code === 'core.no_host') return deps.meta;
    return bridgeAnchor(deps);
  }
}
