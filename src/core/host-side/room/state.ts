import * as z from 'zod';
import type { Db, KernelMeta, WriteTx } from '../../db';

/** What the desktop said last about the room. The number outlives the room (L24b §5.18.1). */

const KEY = 'hostRoom.state';
const State = z.object({
  /** Only grows. A list with a lower one is of a desktop that went back in time. */
  rev: z.int().min(0),
  /** Of the whole list, so that two lists with one number are told apart. */
  digest: z.string(),
  relayUrl: z.string().nullable(),
});
export type RoomState = z.infer<typeof State>;
const NONE: RoomState = { rev: 0, digest: '', relayUrl: null };

export function createRoomState({ meta, db }: { meta: KernelMeta; db: Db }) {
  const read = (): RoomState => State.catch(NONE).parse(meta.get(KEY) ?? NONE);
  const set = (tx: WriteTx, next: RoomState) => meta.set(tx, KEY, next);
  return {
    read,
    set,
    close: () => db.write((tx) => set(tx, { ...read(), relayUrl: null, digest: '' })),
  };
}
