import * as z from 'zod';
import { PrincipalSchema } from '@koda/contracts/schemas/principal';
import type { Db, WriteTx } from '../../db';

/** What this desktop still has to tell a host (`host_sync`, L24b §2.2, §5.24). */

const CloseSchema = z.strictObject({
  /** The session of the host. The mirror may be deleted by then. */
  session: z.string(),
  delete: z.boolean(),
});
/**
 * A run of a conversation that was deleted before the host had answered for it. Nothing here names
 * its session there, so what the host has of it is found by the run (R5320).
 */
const GivenUpSchema = z.strictObject({ run: z.string() });
const DeletionSchema = z.strictObject({
  /** The mirror. The host may not have named its session yet. */
  session: z.string(),
  messageId: z.string(),
  controlId: z.string(),
});
const RewindSchema = z.strictObject({
  /** The mirror. */
  session: z.string(),
  messageId: z.string(),
  files: z.enum(['restore', 'keep']),
  force: z.boolean().optional(),
  digest: z.string().optional(),
  by: PrincipalSchema,
});
export type OwedRewind = z.infer<typeof RewindSchema>;
export type OwedClose = z.infer<typeof CloseSchema>;
export type OwedDeletion = z.infer<typeof DeletionSchema>;

const LISTS = {
  pending_closes: z.array(z.union([CloseSchema, GivenUpSchema])),
  pending_deletes: z.array(DeletionSchema),
  pending_rewinds: z.array(RewindSchema),
} as const;
type Column = keyof typeof LISTS;

export function createOwed(db: Db) {
  function read<C extends Column>(
    from: Pick<Db, 'conn'>,
    column: C,
    hostId: string,
  ): z.infer<(typeof LISTS)[C]> {
    const text = from.conn
      .prepare(`select ${column} from host_sync where host_id = ?`)
      .pluck()
      .get(hostId) as string | undefined;
    return LISTS[column].parse(JSON.parse(text ?? '[]')) as z.infer<(typeof LISTS)[C]>;
  }
  function write(tx: WriteTx, column: Column, hostId: string, list: unknown[]): void {
    tx.conn
      .prepare(
        `insert into host_sync (host_id, ${column}) values (@hostId, @list)
         on conflict (host_id) do update set ${column} = @list`,
      )
      .run({ hostId, list: JSON.stringify(list) });
  }

  const isClose = (item: OwedClose | { run: string }): item is OwedClose => 'session' in item;

  return {
    closes: (hostId: string) => read(db, 'pending_closes', hostId).filter(isClose),
    deletions: (hostId: string, from: Pick<Db, 'conn'> = db) =>
      read(from, 'pending_deletes', hostId),

    close(tx: WriteTx, hostId: string, close: OwedClose): void {
      const list = read(tx, 'pending_closes', hostId);
      const known = list.filter(isClose).find(({ session }) => session === close.session);
      if (known) known.delete ||= close.delete;
      else list.push(close);
      write(tx, 'pending_closes', hostId, list);
    },
    closed(tx: WriteTx, hostId: string, done: OwedClose): void {
      const rest = read(tx, 'pending_closes', hostId).filter(
        // It may have grown into a deletion while the answer was on its way.
        (item) => !isClose(item) || item.session !== done.session || item.delete !== done.delete,
      );
      write(tx, 'pending_closes', hostId, rest);
    },

    givenUp: (hostId: string, from: Pick<Db, 'conn'> = db): string[] =>
      read(from, 'pending_closes', hostId).flatMap((item) => (isClose(item) ? [] : [item.run])),
    giveUp(tx: WriteTx, hostId: string, runs: readonly string[]): void {
      const list = read(tx, 'pending_closes', hostId);
      write(tx, 'pending_closes', hostId, [...list, ...runs.map((run) => ({ run }))]);
    },
    /** The host does not have it and never takes it, or its session is owed by its own name. */
    foundOut(tx: WriteTx, hostId: string, run: string): void {
      const rest = read(tx, 'pending_closes', hostId).filter(
        (item) => isClose(item) || item.run !== run,
      );
      write(tx, 'pending_closes', hostId, rest);
    },

    rewinds: (hostId: string) => read(db, 'pending_rewinds', hostId),
    /** One for each mirror: the last one that was asked. */
    rewind(tx: WriteTx, hostId: string, rewind: OwedRewind): void {
      const list = read(tx, 'pending_rewinds', hostId);
      const others = list.filter(({ session }) => session !== rewind.session);
      write(tx, 'pending_rewinds', hostId, [...others, rewind]);
    },
    rewound(tx: WriteTx, hostId: string, sessionId: string): void {
      const list = read(tx, 'pending_rewinds', hostId);
      const rest = list.filter(({ session }) => session !== sessionId);
      if (rest.length < list.length) write(tx, 'pending_rewinds', hostId, rest);
    },

    deletion(tx: WriteTx, hostId: string, deletion: OwedDeletion): void {
      const list = read(tx, 'pending_deletes', hostId);
      if (list.some(({ messageId }) => messageId === deletion.messageId)) return;
      write(tx, 'pending_deletes', hostId, [...list, deletion]);
    },
    deleted(tx: WriteTx, hostId: string, of: (deletion: OwedDeletion) => boolean): void {
      const list = read(tx, 'pending_deletes', hostId);
      const rest = list.filter((item) => !of(item));
      if (rest.length < list.length) write(tx, 'pending_deletes', hostId, rest);
    },
  };
}
export type Owed = ReturnType<typeof createOwed>;
