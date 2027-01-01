import type { WriteTx } from '../../db';
import type { EventIntakeDeps } from './ports';

/** What the intake remembers of a subscription next to its row (L18 §4.5). */

export interface Note {
  /** Times at which a reconcile pass found what no delivery had brought. */
  misses?: number[];
  lastPassAt?: number;
  /** Nothing needs it since then. */
  unusedSince?: number;
  /** `verify` waits for a delivery until then. */
  verifyUntil?: number;
  /** The events the vendor was asked for. */
  events?: string[];
  /** The address the vendor was given. */
  base?: string;
  /** A desktop put it on this host. It stays for as long as an install names it. */
  installed?: true;
}

const KEY = 'intake.subscriptions';

export function createNotes({ meta }: Pick<EventIntakeDeps, 'meta'>) {
  const all = () => (meta.get(KEY) ?? {}) as unknown as Record<string, Note>;
  const keep = (tx: WriteTx, notes: Record<string, Note>) =>
    meta.set(tx, KEY, notes as unknown as Parameters<typeof meta.set>[2]);
  return {
    get: (id: string): Note => all()[id] ?? {},
    patch(tx: WriteTx, id: string, patch: { [K in keyof Note]: Note[K] | undefined }): void {
      const notes = all();
      const next = Object.entries({ ...notes[id], ...patch }).filter(
        ([, value]) => value !== undefined,
      );
      keep(tx, { ...notes, [id]: Object.fromEntries(next) });
    },
    drop(tx: WriteTx, id: string): void {
      const { [id]: _gone, ...rest } = all();
      keep(tx, rest);
    },
  };
}

export type Notes = ReturnType<typeof createNotes>;
