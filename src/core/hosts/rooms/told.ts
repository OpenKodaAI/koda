import * as z from 'zod';
import type { Db, KernelMeta, WriteTx } from '../../db';

/** What each host was told and what it said about its room. No key of a device is in it. */

const Told = z.object({
  /** Written before it is sent, so two lists never have the same number. */
  rev: z.int().min(0),
  /** Of the list that the host took. Empty: it owes an answer. */
  digest: z.string(),
  /** When it took it, on the clock of this computer. */
  at: z.int(),
  roomId: z.string().nullable(),
  publicKey: z.string().nullable(),
});
export type Told = z.infer<typeof Told>;
const NONE: Told = { rev: 0, digest: '', at: 0, roomId: null, publicKey: null };
const keyOf = (hostId: string) => `hosts.room.${hostId}`;

export function createTold({ db, meta }: { db: Db; meta: KernelMeta }) {
  const get = (hostId: string): Told => Told.catch(NONE).parse(meta.get(keyOf(hostId)) ?? NONE);
  return {
    get,
    set: (hostId: string, change: Partial<Told>): Told =>
      db.write((tx: WriteTx) => {
        const next = { ...get(hostId), ...change };
        meta.set(tx, keyOf(hostId), next);
        return next;
      }),
  };
}
export type ToldRooms = ReturnType<typeof createTold>;
