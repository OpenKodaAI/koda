import type { RandomBytes } from '@koda/noise';
import type { Principal } from '@koda/contracts/principal';
import type { ChangeFeed, Db, EventPublisher } from '../db';
import type { Clock, Logger } from '../kernel';
import type { CardDeps } from './call-card';
import { createCredentials } from './credentials';
import { createDeviceCalls } from './device-calls';
import { createLifetimes } from './lifetimes';
import { createParking } from './parking';
import type {
  CallApprovals,
  DeviceParticipant,
  DeviceRegistry,
  PushTransport,
  RemoteSecrets,
} from './ports';
import { createPush } from './push';
import { createVerification } from './verification';

/** What a paired device is trusted with, put together: its proof, its calls, its pushes. */

export interface TrustDeps extends EventPublisher {
  db: Db;
  feed: ChangeFeed;
  clock: Clock;
  logger: Logger;
  random: RandomBytes;
  secrets: RemoteSecrets;
  approvals: CallApprovals;
  card: CardDeps;
  pushTransport: PushTransport;
  approvalMs(): number;
}

export function createTrust(
  deps: TrustDeps,
  at: {
    devices: Pick<DeviceRegistry, 'get'> & { list(): readonly { id: string }[] };
    connected(deviceId: string): boolean;
    enabled(): boolean;
  },
) {
  const { devices } = at;
  const credentials = createCredentials(deps);
  const lifetimes = createLifetimes(at.connected);
  const parking = createParking(deps.approvals);
  const verification = createVerification({
    ...deps,
    devices,
    credentials,
    refresh: (id) => deps.approvals.touch(id),
  });
  const push = createPush({ ...deps, devices, transport: deps.pushTransport, enabled: at.enabled });
  const calls = createDeviceCalls({ ...deps, devices, parking, verification, lifetimes });

  const participant: DeviceParticipant = {
    paired: (tx, pairingId, id) => credentials.participant.paired?.(tx, pairingId, id),
    revoked(tx, id) {
      credentials.participant.revoked?.(tx, id);
      push.participant.revoked?.(tx, id);
    },
    ended(id, reason) {
      lifetimes.end(id);
      parking.endDevice(id);
      verification.ended(id);
      push.participant.ended?.(id, reason);
    },
  };
  return {
    participant,
    credentials,
    verification,
    push,
    calls,
    /** What was given on its connection goes with it. */
    left: lifetimes.end,
    /** A person who has lost trust wants nothing to go on (L09 §5.16). */
    killed: lifetimes.endAll,
    clearCredential(id: string, by: Principal): void {
      credentials.clear(id, devices, by);
      verification.ended(id);
    },
    stop(): void {
      push.stop();
      parking.stop();
      verification.stop();
    },
  };
}
export type Trust = ReturnType<typeof createTrust>;
