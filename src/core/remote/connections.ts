import type { RefusedWord, RemoteChannel, RemoteLink, RemoteRpc } from './ports';
import { DeviceIdSchema } from '@koda/contracts/entities/remote';
import type { Principal } from '@koda/contracts/principal';
import { publishEvent, type Db, type EventPublisher } from '../db';
import {
  inBackground,
  rpcPipe,
  type CancelTimer,
  type Clock,
  type IdGenerator,
  type Logger,
  type RpcPipe,
} from '../kernel';
import { CLOSE } from './close-codes';
import { createRoom, type RoomRule } from './crowd';
import type { Devices } from './devices';
import type { Admission, OpenChannel, Wire } from './greeting';
import type { ProvenPeer } from './pairing';
import { RELAY_SOURCE } from './source';

/** The open channels, their limits, and the end of a device that is connected (L24 §4.3, §5.7). */

export const MAX_CONNECTIONS = 8;
export const MAX_PER_PEER = 3;
/** Channels that claimed nothing. A phone claims with its first message (R4790). */
export const UNCLAIMED: RoomRule = { limit: 8, share: 3, keepMs: 0 };
/** After the last state of a pairing its stream still has to arrive. */
const FAREWELL_MS = 2_000;
/** A timer cannot wait longer than 24 days, and a computer that slept may be late. */
const LONGEST_WAIT_MS = 86_400_000;
const SEEN_EVERY_MS = 60_000;
/** When the end of a device could not be stored. */
const ARM_AGAIN_MS = 60_000;

export interface ConnectionsDeps extends EventPublisher {
  db: Db;
  clock: Clock;
  ids: IdGenerator;
  rpc: RemoteRpc;
  devices: Pick<Devices, 'get' | 'expireDue' | 'seen'>;
  failed(source: string | null, reason: string): void;
  /** A device has no connection any more. */
  left(deviceId: string): void;
  /** The number of connected devices changed. */
  changed(): void;
  logger?: Pick<Logger, 'warn'>;
}
interface Entry extends RemoteChannel {
  readonly peer: ProvenPeer;
  readonly wire: Wire;
  readonly pipe: RpcPipe;
  claimed: boolean;
  why: string | undefined;
  /** Gives back the place among the ones that claimed nothing. */
  leave: (() => void) | undefined;
}
export type Goodbye = 'revoked' | 'expired' | 'scopes' | 'stopped';
const WORDS: Record<Goodbye, [code: number, word?: RefusedWord]> = {
  revoked: [CLOSE.auth, 'revoked'],
  expired: [CLOSE.auth, 'expired'],
  scopes: [CLOSE.again],
  stopped: [CLOSE.again],
};

export function createConnections(deps: ConnectionsDeps) {
  const { clock } = deps;
  const open = new Map<string, Entry>();
  let cancelExpiry: CancelTimer | undefined;
  const farewells = new Set<CancelTimer>();
  const unclaimed = createRoom(clock, UNCLAIMED);
  const all = () => [...open.values()];
  const devices = () => all().filter((entry) => entry.deviceId !== null);

  /** One timer for the device that ends first, and none while no device is connected. */
  function arm(): void {
    // Closes the ones whose time passed, and each of them comes back here first.
    deps.devices.expireDue();
    cancelExpiry?.();
    cancelExpiry = undefined;
    const ends = devices().flatMap(({ deviceId }) => {
      const device = deviceId === null ? undefined : deps.devices.get(deviceId);
      return device ? [device.expiresAt] : [];
    });
    if (ends.length === 0) return;
    const wait = Math.min(LONGEST_WAIT_MS, Math.max(0, Math.min(...ends) - clock.now()));
    cancelExpiry = clock.setTimer(wait, again);
  }
  /** `arm` writes. A device whose time passed can do nothing meanwhile: its rights end by the time. */
  function again(): void {
    if (!inBackground(deps.logger, 'the end of a device', arm))
      cancelExpiry = clock.setTimer(ARM_AGAIN_MS, again);
  }
  function tell(entry: Entry, deviceId: string, end?: string): void {
    const common = { deviceId: DeviceIdSchema.parse(deviceId), connectionId: entry.id };
    const entity = { entityKind: 'device', entityId: deviceId };
    deps.db.whenIdle(() =>
      deps.db.write((tx) => {
        if (end === undefined)
          publishEvent(
            deps,
            tx,
            'remote.connection_opened',
            entry.principal,
            { ...common, source: entry.source },
            entity,
          );
        else {
          const seconds = Math.max(0, Math.round((clock.now() - entry.openedAt) / 1_000));
          const payload = { ...common, reason: end, seconds };
          publishEvent(deps, tx, 'remote.connection_closed', entry.principal, payload, entity);
        }
      }),
    );
  }
  function closed(entry: Entry, code: number | null): void {
    if (!open.delete(entry.id)) return;
    entry.leave?.();
    entry.pipe.closed();
    if (entry.deviceId === null) {
      if (!entry.claimed && entry.why === undefined) deps.failed(entry.source, 'unknown');
      return;
    }
    tell(entry, entry.deviceId, entry.why ?? (code === null ? 'peer' : `code ${code.toString()}`));
    if (!devices().some(({ deviceId }) => deviceId === entry.deviceId)) deps.left(entry.deviceId);
    deps.changed();
    arm();
  }
  function goodbye(entries: readonly Entry[], why: Goodbye): void {
    for (const entry of entries) {
      entry.why = why;
      entry.wire.close(...WORDS[why]);
    }
  }

  /** A place at a relay is rare: the phone that came back takes the one that it had (L24 §5.8). */
  function replaceClaimed(entry: Entry): void {
    if (entry.source !== RELAY_SOURCE) return;
    for (const one of all())
      if (one !== entry && one.claimed && one.deviceId === null) one.wire.close(CLOSE.again);
  }

  return {
    open(
      who: Exclude<Admission, { refused: unknown }>,
      peer: ProvenPeer,
      wire: Wire,
      link: RemoteLink,
    ): OpenChannel | number {
      const deviceId = who.as === 'device' ? who.deviceId : null;
      const same = all().filter((one) => Buffer.compare(one.peer.key, peer.key) === 0);
      // A phone that lost its line has dead sockets here for up to a minute. It takes the oldest.
      if (same.length >= MAX_PER_PEER) same[0]?.wire.close(CLOSE.tooMany);
      if (deviceId !== null && devices().length >= MAX_CONNECTIONS) return CLOSE.tooMany;

      const id = `remote-${deps.ids.ulid()}`;
      const principal: Principal = deviceId === null ? 'pairing' : `device:${deviceId}`;
      const entry: Entry = {
        id,
        principal,
        source: link.source,
        openedAt: clock.now(),
        deviceId,
        close: (code, word) => wire.close(code, word),
        peer,
        wire,
        pipe: rpcPipe(wire.send, () => wire.close(CLOSE.tooLarge)),
        claimed: who.as === 'pairing' && who.claimed,
        why: undefined,
        leave: undefined,
      };
      if (deviceId === null && !entry.claimed)
        entry.leave = unclaimed.enter(link.source, () => wire.close(CLOSE.tooMany));
      open.set(id, entry);
      if (entry.claimed) replaceClaimed(entry);
      deps.rpc.attach(entry.pipe.socket, { clientId: id, principal });
      let seenAt = -Infinity;
      if (deviceId !== null) {
        tell(entry, deviceId);
        deps.changed();
        arm();
      }
      return {
        receive(text) {
          if (deviceId !== null && clock.now() - seenAt >= SEEN_EVERY_MS) {
            seenAt = clock.now();
            deps.devices.seen(deviceId, link.source);
          }
          entry.pipe.deliver(text);
        },
        closed: (code) => closed(entry, code),
      };
    },
    /** What the handshake of this connection proved. Undefined for every other client. */
    peerOf: (clientId: string): ProvenPeer | undefined => open.get(clientId)?.peer,
    /** The phone claimed the pairing with this connection. */
    claimed(clientId: string): void {
      const entry = open.get(clientId);
      if (!entry || entry.claimed) return;
      entry.claimed = true;
      entry.leave?.();
      replaceClaimed(entry);
      entry.wire.known();
    },
    /** The pairing has its last state. The phone reads it and comes back as a device, or not. */
    pairingFinished(key: Uint8Array | null): void {
      const waiting = all().filter(
        (one) => one.deviceId === null && key !== null && Buffer.compare(one.peer.key, key) === 0,
      );
      if (waiting.length === 0) return;
      const cancel = clock.setTimer(FAREWELL_MS, () => {
        farewells.delete(cancel);
        for (const one of waiting) one.wire.close(CLOSE.done);
      });
      farewells.add(cancel);
    },
    closeDevice: (id: string, why: Goodbye) =>
      goodbye(
        devices().filter((entry) => entry.deviceId === id),
        why,
      ),
    closeAll(): void {
      goodbye(all(), 'stopped');
      for (const cancel of farewells) cancel();
      farewells.clear();
    },
    /** A device got more time, or the computer woke up. */
    checkExpiry: arm,
    count: () => devices().length,
    connected: (id: string) => devices().some(({ deviceId }) => deviceId === id),
    /** One device can have more than one connection. */
    connectedDevices: () => new Set(devices().map(({ deviceId }) => deviceId)).size,
  };
}
export type Connections = ReturnType<typeof createConnections>;
