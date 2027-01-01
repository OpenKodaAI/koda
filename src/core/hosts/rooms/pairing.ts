import type { Principal } from '@koda/contracts/principal';
import { KodaError, isKodaError } from '../../kernel';
import { roomOrigin, tokenHashOf, type RoomBridge } from '../../remote';
import type { CoreSession } from '../link/ports';
import type { RoomLists } from './list';
import type { RoomsDeps } from './ports';
import type { ToldRooms } from './told';
import { ROOM_SCOPES } from '@koda/contracts/link/hostlink-devices';

/** Pairing with the room of a host: started and approved here, claimed there (L24b §5.18.1). */

const WAIT_MS = 20_000;
const bytes = (text: string) => new Uint8Array(Buffer.from(text, 'base64url'));

export function createRoomBridge(
  deps: RoomsDeps,
  lists: RoomLists,
  told: ToldRooms,
  /** This Core is ending, and its database with it. */
  over: AbortSignal,
): RoomBridge {
  const { rows, cores, logger } = deps;

  function sessionOf(hostId: string): CoreSession {
    const row = rows.get(hostId);
    if (row.kind === 'local') throw new KodaError('host.not_found');
    if (row.autonomy !== 'on') throw new KodaError('host.autonomy_requires_core');
    if (!lists.isOn(hostId)) throw new KodaError('remote.disabled');
    const session = cores.current(hostId);
    if (!session) throw new KodaError('host.offline');
    return session;
  }
  function checkScopes(scopes: readonly string[]): void {
    if (scopes.some((scope) => !(ROOM_SCOPES as readonly string[]).includes(scope)))
      throw new KodaError('rpc.invalid_input', { detail: 'scopes' });
  }

  /** Follows the pairing at the host until it has an end on one of the two sides. */
  async function follow(session: CoreSession, pairingId: `pai_${string}`): Promise<void> {
    const { pairing } = deps.remote();
    const watch = pairing.watch(pairingId, undefined);
    const live = () => ['open', 'claimed'].includes(watch.read().state);
    while (!over.aborted && !session.signal.aborted && live()) {
      const { state } = watch.read();
      const said = await session.call.hostlink.deviceRoom.pairing({
        ...{ pairingId, waitMs: WAIT_MS, seen: state === 'claimed' ? 'claimed' : 'open' },
      });
      if (said.state === 'expired') return pairing.expiredThere(pairingId);
      if (said.state === 'claimed') {
        const { publicKey, name, platform, sas } = said;
        // One device is of one place, so a key that is known already gets no second row.
        if (deps.remote().devices.byKey(bytes(publicKey))) {
          pairing.expiredThere(pairingId);
          return void (await session.call.hostlink.deviceRoom.closePairing({
            ...{ pairingId, approved: false },
          }));
        }
        pairing.claimedThere(pairingId, { key: bytes(publicKey), name, platform, sas });
      }
    }
    if (over.aborted) return;
    // Without the link nobody can say yes in time.
    if (live()) pairing.expiredThere(pairingId);
  }

  return {
    checkScopes,
    async start({ hostId, scopes, expiresInDays }, by) {
      const session = sessionOf(hostId);
      checkScopes(scopes);
      // The newest list first. It also says whether the host is in its room now.
      await lists.send(session);
      const { roomId, publicKey } = told.get(hostId);
      const relayUrl = deps.relayUrl();
      if (!roomId || !publicKey || !relayUrl || !lists.attached(hostId))
        throw new KodaError('remote.relay_unreachable');
      const { pairing } = deps.remote();
      const made = pairing.start(
        { scopes, expiresInDays },
        { origin: roomOrigin(relayUrl, roomId), coreKey: bytes(publicKey), hostId },
        by,
      );
      const pairingId = made.pairingId as `pai_${string}`;
      const token = new URLSearchParams(new URL(made.url).hash.slice(1)).get('t') ?? '';
      try {
        await session.call.hostlink.deviceRoom.openPairing({
          pairingId,
          tokenHash: tokenHashOf(token).toString('base64url'),
          expiresAt: Date.parse(made.expiresAt),
        });
      } catch (error) {
        pairing.expiredThere(pairingId);
        throw error;
      }
      void follow(session, pairingId).catch((error: unknown) => {
        if (over.aborted) return;
        if (!isKodaError(error)) throw error;
        logger.info('a pairing with a host ended', { hostId, code: error.code });
        pairing.expiredThere(pairingId);
      });
      return { ...made, pairingId };
    },
    async approve(input, by: Principal) {
      const { pairing, devices } = deps.remote();
      const hostId = pairing.hostOf(input.pairingId) ?? '';
      const session = sessionOf(hostId);
      checkScopes(input.scopes);
      const { id } = pairing.approve(input, by);
      const pairingId = input.pairingId as `pai_${string}`;
      try {
        await lists.send(session);
        await session.call.hostlink.deviceRoom.closePairing({ pairingId, approved: true });
      } catch (error) {
        // The host may have it by now. The list that is owed takes it out again.
        devices.revoke(id, by);
        throw isKodaError(error) ? error : new KodaError('host.offline');
      }
      return id;
    },
    async reject(pairingId) {
      const { pairing } = deps.remote();
      const session = cores.current(pairing.hostOf(pairingId) ?? '');
      // Its time ends soon anyway, and no list names the phone.
      await session?.call.hostlink.deviceRoom
        .closePairing({ pairingId: pairingId as `pai_${string}`, approved: false })
        .catch(() => undefined);
    },
  };
}
