import type { RemoteService } from '@koda/contracts/rpc/connection-service';
import type { ConnectionCaller } from '@koda/contracts/rpc/connection-service';
import type { ChangeFeed } from '../db';
import { KodaError, type Clock } from '../kernel';
import type { ProvenPeer } from './pairing';
import type { RoomBridge } from './ports';
import { pairingStream } from './pairing-stream';
import type { Remote } from './service';

/** The procedures of L24 §3.1 that this module answers. Who may call which is the API's to check. */
export function remoteApi(
  remote: Remote,
  deps: { clock: Clock; feed: ChangeFeed; rooms?: RoomBridge | undefined },
): RemoteService {
  const done = <T>(value: T) => ({ value, changeSeq: deps.feed.head() });
  const ok = () => done({ ok: true as const });
  const isPhone = (caller: ConnectionCaller) => caller.principal === 'pairing';
  /** What the handshake of this very connection proved. Nothing that the phone says replaces it. */
  function phone(caller: ConnectionCaller): ProvenPeer {
    const peer = isPhone(caller) ? remote.connections.peerOf(caller.clientId) : undefined;
    if (!peer) throw new KodaError('remote.pairing_invalid');
    return peer;
  }

  /** The device of this very connection. */
  function device(caller: ConnectionCaller): { id: string; peer: ProvenPeer } {
    const peer = remote.connections.peerOf(caller.clientId);
    if (!peer || !caller.principal.startsWith('device:'))
      throw new KodaError('remote.device_not_found');
    return { id: caller.principal.slice('device:'.length), peer };
  }
  const { trust } = remote;
  function rooms(): RoomBridge {
    if (!deps.rooms) throw new KodaError('host.autonomy_requires_core');
    return deps.rooms;
  }

  return {
    status: () => remote.status(),
    configure: async ({ idempotencyKey: _key, ...input }, { principal }) => {
      await remote.configure(input, principal);
      return done(remote.status());
    },
    enable: async (_input, { principal }) => {
      await remote.enable(principal);
      return done(remote.status());
    },
    disable: async (_input, { principal }) => {
      await remote.disable(principal);
      return done(remote.status());
    },
    verify: ({ idempotencyKey: _key, ...proof }, caller) =>
      done(trust.verification.unlock(device(caller).id, proof)),
    endInputGrant({ terminalId, deviceId }, caller) {
      return done({ ended: trust.calls.endInputGrant(caller, terminalId, deviceId) });
    },
    pairing: {
      async start(input, { principal }) {
        const { hostId } = input;
        if (hostId === undefined) return done(remote.startPairing(input, principal));
        return done(await rooms().start({ ...input, hostId }, principal));
      },
      claim(input, caller) {
        const result = remote.pairing.claim(input, phone(caller));
        remote.connections.claimed(caller.clientId);
        return done(result);
      },
      async approve(input, { principal }) {
        if (remote.pairing.hostOf(input.pairingId) !== undefined)
          return done(remote.view(await rooms().approve(input, principal), principal));
        const { id } = remote.pairing.approve(input, principal);
        return done(remote.view(id, principal));
      },
      async reject({ pairingId }) {
        if (remote.pairing.hostOf(pairingId) !== undefined) await rooms().reject(pairingId);
        remote.pairing.reject(pairingId);
        return ok();
      },
      registerWebauthn({ pairingId, idempotencyKey: _key, ...input }, caller) {
        trust.credentials.onPairing(pairingId, input, phone(caller), remote.pairing);
        return ok();
      },
      result({ pairingId }, caller) {
        const peer = isPhone(caller) ? phone(caller) : undefined;
        return pairingStream(deps.clock, remote.pairing.watch(pairingId, peer), caller.signal);
      },
    },
    devices: {
      list: (_input, { principal }) => remote.list(principal),
      update({ idempotencyKey: _key, ...change }, { principal }) {
        if (change.scopes && remote.devices.get(change.id)?.hostId != null)
          rooms().checkScopes(change.scopes);
        remote.devices.update(change);
        return done(remote.view(change.id, principal));
      },
      renew({ id, days }, { principal }) {
        remote.devices.renew(
          id,
          days === undefined ? remote.status().deviceLifetimeDays : days,
          principal,
        );
        remote.connections.checkExpiry();
        return done(remote.view(id, principal));
      },
      registerWebauthn({ idempotencyKey: _key, ...input }, caller) {
        const { id, peer } = device(caller);
        trust.credentials.onDevice(id, input, peer, remote.devices);
        return ok();
      },
      allowWebauthnRegistration({ id }, { principal }) {
        trust.credentials.allow(id, remote.devices);
        return done(remote.view(id, principal));
      },
      clearWebauthn({ id }, { principal }) {
        trust.clearCredential(id, principal);
        return done(remote.view(id, principal));
      },
      revoke({ id }, { principal }) {
        remote.devices.revoke(id, principal);
        return ok();
      },
    },
    push: {
      async subscribe({ idempotencyKey: _key, ...input }, caller) {
        await trust.push.subscribe(device(caller).id, input);
        return ok();
      },
      unsubscribe(_input, caller) {
        trust.push.unsubscribe(device(caller).id);
        return ok();
      },
      test: async ({ deviceId }) => done(await trust.push.test(deviceId)),
    },
  };
}
