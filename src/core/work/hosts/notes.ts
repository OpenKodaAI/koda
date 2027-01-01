import type { JsonValue, WriteTx } from '../../db';
import type { EventResource } from '../intake';
import type { HostWorkDeps } from './ports';
import { AutomationIntakeV1Schema, type AutomationIntakeV1 } from './schemas';

/**
 * What this computer has to remember about an automation that is away and that is no part of
 * `host_installs`: where its own events ended, which version it told, and what it knew when it left.
 */

export interface Note {
  hostId: string;
  /** When it left, and the last event that was stored by then. */
  at: number;
  leftAt: number;
  /** The last event that was stored when it came back. Null while it is away. */
  backAt: number | null;
  /** The same two numbers of earlier stays: an event of then can still wait for its consumer. */
  before?: [leftAt: number, backAt: number][];
  rev: number;
  /** Of the definition that has this `rev`. */
  digest: string;
  copyKnowledge: boolean;
  /** What its trigger watches, with the events it needs. */
  watches: (EventResource & { events: string[] })[];
  /** `automations.host_id` from before. */
  target: string | null;
}

/** Runs of one sync that are stored and not announced yet. */
export interface SyncNote {
  automationIds: string[];
  runs: number;
  old: number;
}

export function createNotes({ meta, db }: Pick<HostWorkDeps, 'meta' | 'db'>) {
  const noteKey = (id: string) => `hosts.automation.${id}`;
  const seedKey = (id: string) => `hosts.seed.${id}`;
  const syncKey = (hostId: string) => `hosts.sync.${hostId}`;
  const put = (tx: WriteTx, key: string, value: unknown) =>
    meta.set(tx, key, (value ?? null) as JsonValue);
  const drop = db.conn.prepare('delete from kernel_meta where key = ?');

  return {
    get: (id: string) => (meta.get(noteKey(id)) as Note | null | undefined) ?? undefined,
    set: (tx: WriteTx, id: string, note: Note) => put(tx, noteKey(id), note),
    seed(id: string): AutomationIntakeV1 | undefined {
      const stored = meta.get(seedKey(id));
      return stored === undefined ? undefined : AutomationIntakeV1Schema.parse(stored);
    },
    setSeed: (tx: WriteTx, id: string, seed: AutomationIntakeV1) => put(tx, seedKey(id), seed),
    dropSeed: (_tx: WriteTx, id: string) => void drop.run(seedKey(id)),
    forget(_tx: WriteTx, id: string): void {
      drop.run(noteKey(id));
      drop.run(seedKey(id));
    },
    sync: (hostId: string) =>
      (meta.get(syncKey(hostId)) as SyncNote | null | undefined) ?? {
        automationIds: [],
        runs: 0,
        old: 0,
      },
    setSync: (tx: WriteTx, hostId: string, note: SyncNote) => put(tx, syncKey(hostId), note),
    dropSync: (_tx: WriteTx, hostId: string) => void drop.run(syncKey(hostId)),
  };
}

export type Notes = ReturnType<typeof createNotes>;
