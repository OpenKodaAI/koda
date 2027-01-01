import * as z from 'zod';
import type { Db, WriteTx } from '../../db';

/**
 * What the Core of a host keeps about its desktop (L24b §2.7). Both tables hold one text for each
 * key. A value that cannot be read counts as never written.
 */
const Ms = z.coerce.number().int().min(0);
const Ids = z
  .string()
  .transform((text): unknown => JSON.parse(text))
  .pipe(z.array(z.string()))
  .catch([]);
const AUTONOMY = ['lastDesktopAt'] as const;
type Key =
  | 'lastLinkedAt'
  | 'maxOfflineMs'
  | 'idleExitMs'
  | 'closedSessionRetentionMs'
  | 'switchedHere'
  | 'switchLifted'
  | (typeof AUTONOMY)[number];

export interface LinkState {
  get(key: Key): number | undefined;
  /** A desktop proved itself at this time, or still answers (L24b §5.14 step 2). */
  seen(at: number): void;
  settings(values: {
    maxOfflineMs: number;
    idleExitMs: number;
    closedSessionRetentionMs: number;
  }): void;
  /** The runs that the offline limit paused last (§5.26). */
  pausedOffline(runIds: readonly string[]): void;
  offlinePaused(): string[];
  /** Somebody engaged the kill switch on this host itself, also while it was engaged (§5.26). */
  switchedHere(): void;
  /** Which time that was, while a person at the desktop has not released it. */
  heldHere(): number | undefined;
  /**
   * A release of the desktop. `seen` is the last time that the person who released it knew of. False
   * when somebody engaged it here since then: the switch stays.
   */
  liftHere(tx: WriteTx, seen: number): boolean;
  /** Installed automations fire nothing until both sides match (L24b §5.22). */
  quiesced(): boolean;
  quiesce(on: boolean): void;
}

export function createLinkState(db: Db): LinkState {
  const tableOf = (key: Key) =>
    (AUTONOMY as readonly string[]).includes(key) ? 'autonomy_state' : 'link_state';
  const read = (table: string, key: string) =>
    db.conn.prepare(`select value from ${table} where key = ?`).pluck().get(key) as
      string | undefined;
  const write = (table: string, key: string, value: string) =>
    db.conn
      .prepare(
        `insert into ${table} (key, value) values (?, ?) on conflict (key) do update set value = excluded.value`,
      )
      .run(key, value);

  const get: LinkState['get'] = (key) =>
    Ms.optional()
      .catch(undefined)
      .parse(read(tableOf(key), key));

  return {
    get,
    seen(at) {
      db.write(() => {
        write('link_state', 'lastLinkedAt', String(at));
        write('autonomy_state', 'lastDesktopAt', String(at));
      });
    },
    settings(values) {
      db.write(() => {
        for (const [key, value] of Object.entries(values)) write('link_state', key, String(value));
      });
    },
    pausedOffline: (runIds) =>
      db.write(() => write('link_state', 'offlinePausedRunIds', JSON.stringify(runIds))),
    offlinePaused: () => Ids.parse(read('link_state', 'offlinePausedRunIds')),
    switchedHere: () =>
      db.write(() => write('link_state', 'switchedHere', String((get('switchedHere') ?? 0) + 1))),
    heldHere() {
      const times = get('switchedHere') ?? 0;
      return times > (get('switchLifted') ?? 0) ? times : undefined;
    },
    liftHere(_tx, seen) {
      const times = get('switchedHere') ?? 0;
      if (times > Math.max(seen, get('switchLifted') ?? 0)) return false;
      if (times > 0) write('link_state', 'switchLifted', String(times));
      return true;
    },
    quiesced: () => read('autonomy_state', 'quiesced') === '1',
    quiesce(on) {
      if ((read('autonomy_state', 'quiesced') === '1') === on) return;
      db.write(() => write('autonomy_state', 'quiesced', on ? '1' : '0'));
    },
  };
}
