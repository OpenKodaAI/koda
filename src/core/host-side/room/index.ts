import { createHash } from 'node:crypto';
import type { RemoteSecrets, RemoteSettings } from '../../remote';
import { canonicalJson, KodaError, Waker } from '../../kernel';
import type { HostRoomDeps, RoomList, RoomServices } from './ports';
import { createRoomState } from './state';

export { roomAccess } from './access';
export type { HostRoomDeps, RoomServices } from './ports';

/** Paired devices answer this host while its desktop is away (L24b §5.18.1). */

const bytes = (text: string) => new Uint8Array(Buffer.from(text, 'base64url'));
const text = (value: Uint8Array) => Buffer.from(value).toString('base64url');
const KEYS = ['core_static_key', 'relay_room_key', 'vapid_private_key'] as const;
const DAYS = 30;
const NEVER = new AbortController().signal;

export function createHostRoom(deps: HostRoomDeps) {
  const { db, clock, vault, desktop } = deps;
  const state = createRoomState(deps);
  /** Others could read the keys of this room, so nobody is let in with them. */
  let exposed = false;

  const digestOf = (list: RoomList) =>
    createHash('sha256').update(canonicalJson(list)).digest('hex');
  function keep(list: RoomList, digest: string): void {
    const { devices } = deps.remote();
    db.write((tx) => {
      state.set(tx, { rev: list.rev, digest, relayUrl: list.relayUrl });
      devices.replaceAll(
        tx,
        list.devices.map((one) => ({ ...one, publicKey: bytes(one.publicKey) })),
        list.relayUrl === null ? '' : new URL(list.relayUrl).origin,
        desktop,
      );
    });
  }
  function forgetKeys(): void {
    for (const name of KEYS) vault.own.delete(name);
  }
  const answer = (rev: number) => {
    const { place, room, status } = deps.remote();
    const at = place();
    const id = room();
    const open = at !== undefined && id !== undefined;
    return {
      rev,
      roomId: open ? id : null,
      publicKey: open ? text(at.coreKey) : null,
      attached: open && status().state === 'listening',
    };
  };
  const closed = (rev: number) => ({ rev, roomId: null, publicKey: null, attached: false });

  const services: RoomServices = {
    async set(list) {
      const known = state.read();
      const digest = digestOf(list);
      // The number of the newer list tells a desktop that it went back in time.
      if (list.rev < known.rev) return answer(known.rev);
      if (list.rev === known.rev && digest !== known.digest) {
        // Two histories with one number. Neither list is the newer one, so the next number is.
        db.write((tx) => state.set(tx, { ...known, rev: known.rev + 1 }));
        return answer(known.rev + 1);
      }
      if (list.rev > known.rev) keep(list, digest);
      exposed = vault.state() === 'key_file_insecure';
      if (!list.enabled) {
        await deps.remote().followSettings();
        forgetKeys();
        return closed(list.rev);
      }
      await deps.remote().followSettings();
      return answer(list.rev);
    },
    openPairing({ pairingId, tokenHash, expiresAt }) {
      const { pairing, place } = deps.remote();
      const at = place();
      if (!at) throw new KodaError('remote.disabled');
      pairing.offer({ id: pairingId, tokenHash: bytes(tokenHash), expiresAt }, at.origin, desktop);
      return { ok: true };
    },
    async pairing({ pairingId, seen, waitMs }, { signal = NEVER }) {
      const watch = deps.remote().pairing.watch(pairingId, undefined);
      const waker = new Waker<'changed'>(clock);
      const stop = watch.listen(waker);
      try {
        if (watch.read().state === seen) await waker.wait(waitMs, signal);
        const { state: now, key, name, platform, sas } = watch.read();
        if (now === 'open') return { state: 'open' };
        if (now === 'claimed' && key && name && platform && sas)
          return { state: 'claimed', publicKey: text(key), name, platform, sas };
        return { state: 'expired' };
      } finally {
        stop();
      }
    },
    closePairing({ pairingId, approved }) {
      deps.remote().pairing.finishHere(pairingId, approved);
      return { ok: true };
    },
  };

  /** For `createRemote`: this Core listens in its room at the relay, and nowhere else. */
  const settings: RemoteSettings = {
    read: () => {
      const { relayUrl } = state.read();
      return {
        ...{ enabled: relayUrl !== null && !exposed, reach: 'relay', relayUrl, port: 0 },
        ...{ publicOrigin: null, tunnelClientHeader: null },
        ...{ keepAwake: false, deviceLifetimeDays: DAYS },
      };
    },
    write: () =>
      Promise.reject(new KodaError('rpc.forbidden', { params: { reason: 'principal' } })),
  };
  const secrets: RemoteSecrets = {
    // A report about lost entries says nothing against the key that is there now.
    unlocked: () => !['none', 'key_file_insecure'].includes(vault.state()),
    onUnlocked: () => () => undefined,
    read: (name) => vault.own.get(name),
    write(name, value) {
      vault.own.set(name, value);
      return Promise.resolve();
    },
  };

  return {
    ...{ services, settings, secrets },
    /** The vault has a new key, or it was wiped. Keys that were in it are of no use any more. */
    async vaultChanged(ended: boolean): Promise<void> {
      if (state.read().relayUrl === null) return;
      const { relayUrl } = state.read();
      state.close();
      exposed = false;
      await deps.remote().followSettings();
      forgetKeys();
      if (ended) return;
      db.write((tx) => state.set(tx, { ...state.read(), relayUrl }));
      await deps.remote().followSettings();
    },
  };
}
export type HostRoom = ReturnType<typeof createHostRoom>;
