import { isKodaError } from '../../kernel';
import type { CoreSession } from '../link/ports';
import { createRoomLists } from './list';
import { createRoomBridge } from './pairing';
import type { RoomsDeps, WriteTx } from './ports';
import { createTold } from './told';

export type { RoomsDeps } from './ports';

/** The shortest lease is one day, so a device of a host that stays linked never gets near its end. */
const RENEW_MS = 6 * 3_600_000;
const FIRST_LOOK_MS = 2_000;
const LONGEST_LOOK_MS = 300_000;

/** The devices of the hosts of this desktop (L24b §5.18.1). */
export function createHostRooms(deps: RoomsDeps) {
  const { clock, rows, cores, logger } = deps;
  const over = new AbortController();
  const told = createTold(deps);
  const lists = createRoomLists(deps, told);
  const bridge = createRoomBridge(deps, lists, told, over.signal);
  let cancel: (() => void) | undefined;

  /** Without a link, step 2 of the next one says it before anything else. */
  function tell(hostId: string): void {
    const session = cores.current(hostId);
    if (!session) return;
    void session.ready
      .then(() => lists.send(session))
      .then(() => look(hostId, FIRST_LOOK_MS))
      .catch((error: unknown) => {
        if (over.signal.aborted) return;
        if (!isKodaError(error)) throw error;
        logger.info('a host hears about its devices later', { hostId, code: error.code });
      });
  }
  /** A host joins the relay some seconds after it was asked to. */
  const waits = new Map<string, () => void>();
  function look(hostId: string, after: number): void {
    waits.get(hostId)?.();
    waits.delete(hostId);
    if (!cores.current(hostId) || !lists.isOn(hostId) || lists.attached(hostId)) return;
    waits.set(
      hostId,
      clock.setTimer(after, () => {
        const session = cores.current(hostId);
        if (!session) return;
        void lists
          .send(session)
          .catch(() => undefined)
          .then(() => over.signal.aborted || look(hostId, Math.min(after * 2, LONGEST_LOOK_MS)));
      }),
    );
  }
  function renew(): void {
    for (const { id } of rows.all()) if (lists.isOn(id)) tell(id);
    cancel = clock.setTimer(RENEW_MS, renew);
  }

  return {
    bridge,
    room: {
      /** Everything about devices, whole, before the policy (§5.28 step 2). */
      async send(session: CoreSession): Promise<void> {
        const { hostId } = session;
        if (lists.isOn(hostId) || lists.owed(hostId)) await lists.send(session);
        look(hostId, FIRST_LOOK_MS);
      },
      off: (tx: WriteTx, hostId: string) =>
        void tx.afterCommit(() => deps.remote().devices.revokeOfHost(hostId, 'local-desktop')),
      view(hostId: string) {
        const { roomId } = told.get(hostId);
        if (!lists.isOn(hostId) || roomId === null) return null;
        return { id: roomId, attached: lists.attached(hostId) };
      },
    },
    /** A device, the address of the relay or the lease changed. */
    changed(): void {
      for (const { id } of rows.all()) if (lists.owed(id)) tell(id);
    },
    start(): void {
      cancel = clock.setTimer(RENEW_MS, renew);
    },
    stop(): void {
      over.abort();
      cancel?.();
      for (const end of waits.values()) end();
      waits.clear();
    },
  };
}
export type HostRooms = ReturnType<typeof createHostRooms>;
