import type { Principal } from '@koda/contracts/principal';
import { publishEvent } from '../db';
import { KodaError } from '../kernel';
import { PAIRING_MS, type PairingDeps } from './pairing';
import type { Claim, PairingRecord, createPairingRows } from './pairing-rows';
import type { PairingEvent } from './states';
import type { PairingState } from '@koda/contracts/views/remote';
import { PairingIdSchema } from '@koda/contracts/entities/remote';

/**
 * A pairing that two Cores share (L24b §5.18.1). The desktop made the code and shows the digits, and
 * the phone claims it at the host. Each side has the row, and the token itself is on neither.
 */
export function createRoomPairings(
  deps: PairingDeps,
  at: {
    rows: ReturnType<typeof createPairingRows>;
    get(id: string): PairingRecord;
    step(row: PairingRecord, event: PairingEvent): PairingState | undefined;
    settled(key: Uint8Array | null): void;
    tell(): void;
    expireDue(): void;
    endLive(event: 'replace'): void;
    begin(origin: string, until: number): void;
  },
) {
  const { db, clock } = deps;
  const { rows, get, step } = at;
  return {
    // --- At the desktop --------------------------------------------------------------------------
    hostOf: (id: string) => rows.get(id)?.hostId ?? undefined,
    /** A phone claimed the code at the host, which says who it is. */
    claimedThere(id: string, claim: Claim): void {
      at.expireDue();
      const row = get(id);
      if (row.state !== 'open' || row.hostId === null) return;
      db.write((tx) => {
        rows.claim(tx, id, claim);
        tx.afterCommit(at.tell);
      });
    },
    /** The host does not know the code any more. */
    expiredThere(id: string): void {
      if (rows.live()?.id === id) at.endLive('replace');
    },

    // --- At the host -----------------------------------------------------------------------------
    /** The code of the desktop counts here from now on. */
    offer(
      { id, tokenHash, expiresAt }: { id: string; tokenHash: Uint8Array; expiresAt: number },
      origin: string,
      by: Principal,
    ): void {
      const known = rows.get(id);
      if (known) {
        // The same call again, after its answer was lost.
        if (known.state === 'open' && rows.byTokenHash(tokenHash)?.id === id) return;
        throw new KodaError('remote.pairing_invalid');
      }
      at.endLive('replace');
      deps.limits.unlockPairing();
      const now = clock.now();
      const until = Math.min(expiresAt, now + PAIRING_MS);
      db.write((tx) => {
        const row = { id, tokenHash, scopes: [], days: 1, hostId: null, now, expiresAt: until };
        rows.insert(tx, row);
        publishEvent(deps, tx, 'remote.pairing_started', by, {
          ...{ pairingId: PairingIdSchema.parse(id), scopes: [] },
        });
      });
      at.begin(origin, until);
    },
    /** The person said yes or no at the desktop. A yes needs the device, which came before it. */
    finishHere(id: string, approved: boolean): void {
      at.expireDue();
      const row = get(id);
      const device = row.key && deps.devices.byKey(row.key);
      if (approved && device?.state !== 'active') throw new KodaError('remote.pairing_invalid');
      const to = step(row, { type: approved ? 'approve' : 'reject' });
      if (!to) return;
      db.write((tx) => {
        rows.finish(tx, id, to, approved ? (device?.id ?? null) : null);
        tx.afterCommit(() => at.settled(row.key));
      });
    },
  };
}
