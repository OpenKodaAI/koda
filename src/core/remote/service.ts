import type { KeyPair } from '@koda/noise';
import type { Principal } from '@koda/contracts/principal';
import type { RemoteConfig } from '@koda/contracts/entities/remote';
import { publishEvent } from '../db';
import { KodaError, asKodaError, inBackground, type IdGenerator } from '../kernel';
import { checkReach, standsAt } from './addresses';
import { createConnections } from './connections';
import { deviceView, type DeviceView } from './device-rows';
import { createDevices } from './devices';
import type { FrontDeps } from './front';
import { greet, type Admission } from './greeting';
import { createLimits } from './limits';
import { createPairing } from './pairing';
import type { DeviceParticipant, RemoteLink, RemoteRpc } from './ports';
import { relayRoomKey, roomIdOf } from './relay/room';
import { createServer } from './server';
import { changesOf, sameServer, type RemoteSettings, type RemoteValues } from './settings';
import { statusOf } from './status-view';
import { waitsForPerson } from './tailscale-wait';
import { createTrust, type TrustDeps } from './trust';

/** Remote access as one thing: the server, its connections, the devices and the pairings. */

export interface RemoteDeps
  extends
    TrustDeps,
    Pick<FrontDeps, 'secrets' | 'hostname' | 'shell' | 'tailnet' | 'relay' | 'bindTo' | 'aliveMs'> {
  ids: IdGenerator;
  settings: RemoteSettings;
  rpc: RemoteRpc;
  hello: { coreBuildId: string; contractVersion: string };
  participants: readonly DeviceParticipant[];
}

export function createRemote(deps: RemoteDeps) {
  const { db, clock, settings } = deps;
  const limits = createLimits(deps);
  let dead = false;
  const changed = () => {
    if (dead) return;
    db.whenIdle(() =>
      db.write((tx) =>
        deps.feed.append(tx, [{ topic: 'remote', entityId: null, op: 'invalidate' }]),
      ),
    );
    for (const listener of listeners) listener();
  };
  const listeners = new Set<() => void>();

  function failed(source: string | null, reason: string): void {
    if (dead || !limits.handshakeFailed(source)) return;
    db.whenIdle(() =>
      db.write((tx) =>
        publishEvent(deps, tx, 'remote.handshake_failed', 'system', { source, reason }),
      ),
    );
  }

  const trust = createTrust(deps, {
    devices: { get: (id) => devices.get(id), list: () => devices.list() },
    connected: (id) => connections.connected(id),
    enabled: () => settings.read().enabled,
  });
  const participants = [...deps.participants, trust.participant];
  const devices = createDevices({
    ...deps,
    participants,
    close(id, why) {
      connections.closeDevice(id, why);
      trust.left(id);
    },
  });
  const connections = createConnections({
    ...deps,
    devices,
    failed,
    changed,
    left: (id) => {
      if (!dead) trust.left(id);
    },
  });
  const pairing = createPairing({
    ...deps,
    participants,
    limits,
    devices,
    lifetimeDays: () => settings.read().deviceLifetimeDays,
    finished: (key) => connections.pairingFinished(key),
  });

  function admit(key: Uint8Array, source: string | null, origin: string): Admission {
    const found = devices.byKey(key);
    // One that joined the room of a host is a stranger here (L24b §5.18.1), and so is one that was
    // paired through another address: whoever served that one could read its key (§5.2, §7).
    const known = found?.hostId === null && standsAt(found.origin, origin);
    const device = known ? found : undefined;
    if (device?.state !== 'active' && limits.blocked(source)) return { refused: 'unknown' };
    if (device)
      return device.state === 'active'
        ? { as: 'device', deviceId: device.id }
        : { refused: device.state };
    if (pairing.claimedBy(key)) return { as: 'pairing', claimed: true };
    return pairing.open() ? { as: 'pairing', claimed: false } : { refused: 'unknown' };
  }
  const accept = (link: RemoteLink, keys: KeyPair) =>
    greet(link, {
      clock,
      random: deps.random,
      keys,
      hello: deps.hello,
      mayGreet: limits.mayGreet,
      admit,
      failed,
      broke: (error) =>
        deps.logger.error('remote.connection_broke', { code: asKodaError(error).code }),
      open: (who, peer, wire, own) => connections.open(who, peer, wire, own),
    });

  const server = createServer({
    ...deps,
    accept,
    closeAll: () => connections.closeAll(),
    stopPairing: () => pairing.stop(),
    daily: () => pairing.prune(),
    opened: () => inBackground(deps.logger, 'the keys of remote access', () => oneByOne(prepare)),
    changed,
  });

  /** One change of the settings at a time, with what it does to the server. */
  let queue: Promise<unknown> = Promise.resolve();
  function oneByOne<T>(work: () => Promise<T>): Promise<T> {
    const result = queue.then(work);
    queue = result.catch(() => undefined);
    return result;
  }
  /** The server follows the settings, whoever wrote them. */
  async function follow(): Promise<void> {
    const wanted = settings.read();
    if (!wanted.enabled) return server.stop('disabled');
    if (sameServer(server.config, wanted)) return;
    // The state says why it does not listen. Nobody waits here for an answer.
    await server.start(wanted, { patient: true }).catch(() => undefined);
  }

  /** What is missing in Tailscale keeps the switch on: the state says it, and the server waits (R5904). */
  async function startOrWait(wanted: RemoteValues): Promise<void> {
    await server.start(wanted).catch((error: unknown) => {
      if (!waitsForPerson(asKodaError(error))) throw error;
    });
  }

  let roomId: string | undefined;
  /** The owner of the relay has to know the room before the first connection (L24 §5.8). */
  async function findRoom(): Promise<void> {
    const { relayUrl } = settings.read();
    if (relayUrl === null || !deps.secrets.unlocked()) return;
    const had = roomId;
    try {
      roomId = roomIdOf(await relayRoomKey(relayUrl, deps.secrets, deps.random));
    } catch (error) {
      deps.logger.warn('remote.relay_no_room', { code: asKodaError(error).code });
    }
    if (roomId !== had) changed();
  }
  const listening = () => server.state === 'listening';
  /** A phone has to know the key of push before it can subscribe. Push alone fails without it. */
  async function prepare(): Promise<void> {
    await findRoom();
    if (!listening()) return;
    const had = trust.push.publicKey();
    try {
      await trust.push.prepare();
    } catch (error) {
      deps.logger.warn('push has no key', { code: asKodaError(error).code });
    }
    if (trust.push.publicKey() !== had) changed();
  }
  const status = () =>
    statusOf(settings.read(), server, {
      listening: listening(),
      connections: connections.count(),
      vapidPublicKey: trust.push.publicKey(),
      roomId,
    });
  const view = (id: string, caller: Principal): DeviceView => {
    const device = devices.get(id);
    if (!device) throw new KodaError('remote.device_not_found');
    return deviceView(device, caller, {
      origin: server.front?.address.origin ?? null,
      relayUrl: settings.read().relayUrl,
    });
  };

  return {
    devices,
    pairing,
    connections,
    trust,
    status,
    /** Where a code of this Core leads. Undefined until the keys were read. */
    place(): { origin: string; coreKey: Uint8Array } | undefined {
      const { front, coreKey } = server;
      return front && coreKey && { origin: front.address.origin, coreKey };
    },
    /** The room at the relay, once the vault was open. */
    room: () => roomId,
    view,
    list: (caller: Principal) => devices.list().map(({ id }) => view(id, caller)),
    onChanged(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },

    /** At the start of the Core. A failure is shown in the state and stops nothing. */
    start: () =>
      oneByOne(async () => {
        // A pairing that was open when the Core ended cannot go on: its code is on no screen.
        pairing.stop();
        pairing.prune();
        const { enabled, reach } = settings.read();
        // A Core that ended without a goodbye left its mapping, and nobody uses it now.
        if (!enabled || reach !== 'tailscale') await deps.tailnet?.down().catch(() => undefined);
        await follow();
        await prepare();
      }),
    followSettings: () =>
      oneByOne(async () => {
        await follow();
        await prepare();
      }),
    /** The vault was opened, or a network is there again. */
    retry: () =>
      oneByOne(async () => {
        if (server.state === 'error') await server.network();
        await prepare();
      }),
    networkChanged: () => oneByOne(() => server.network()),
    resumed: () => connections.checkExpiry(),
    /** What was asked of the server, and a look that was due, is over. */
    settled: () => server.settled(),
    shutdown() {
      trust.stop();
      return oneByOne(() => server.stop('shutdown').finally(pairing.halt));
    },
    /** At once, for a Core that ends without a drain. */
    abandon(): void {
      connections.closeAll();
      dead = true;
      trust.stop();
      pairing.halt();
      server.abandon();
    },

    enable: (by: Principal) =>
      oneByOne(async () => {
        const values = settings.read();
        if (listening() && values.enabled) return;
        try {
          await startOrWait(values);
          await settings.write({ enabled: true }, by);
          await prepare();
        } catch (error) {
          // What did not work is not left on, or the next start would try it without anybody asking.
          if (!values.enabled) await server.stop('disabled');
          throw error;
        }
      }),
    disable: (by: Principal) =>
      oneByOne(async () => {
        await server.stop('disabled');
        await settings.write({ enabled: false }, by);
      }),
    /**
     * A change that fails keeps the old one, and the server that ran before runs again. Only what the
     * person has to do in Tailscale is no failure of the change.
     */
    configure: (input: RemoteConfig, by: Principal) =>
      oneByOne(async () => {
        const old = settings.read();
        const change = changesOf(old, input);
        const next: RemoteValues = { ...old, ...change };
        checkReach(next);
        const moves = old.enabled && !sameServer(old, next);
        try {
          if (moves) await startOrWait(next);
          await settings.write(change, by);
          await findRoom();
        } catch (error) {
          if (moves) await server.start(old, { patient: true }).catch(() => undefined);
          throw error;
        }
        changed();
      }),
    startPairing(
      input: { scopes: DeviceView['scopes']; expiresInDays?: number | null | undefined },
      by: Principal,
    ) {
      const { front, coreKey } = server;
      if (!listening() || !front || !coreKey) throw new KodaError('remote.disabled');
      const fingerprint = front.certificate?.fingerprint.replaceAll(':', '').toLowerCase();
      return pairing.start(
        input,
        { origin: front.address.origin, coreKey, ...(fingerprint ? { fingerprint } : {}) },
        by,
      );
    },
  };
}
export type Remote = ReturnType<typeof createRemote>;
