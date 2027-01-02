import type { ServerCertificate } from './certificate';
import type { KeyPair, RandomBytes } from '@koda/noise';
import { KodaError, type Clock } from '../kernel';
import {
  addressOf,
  bindsOf,
  fronted,
  localName,
  type Address,
  type ReachConfig,
} from './addresses';
import { createRooms } from './crowd';
import type { GateRules } from './gate';
import { certificateFor } from './keys';
import { relayRoomKey } from './relay/room';
import { openListener, type ListenerOptions } from './listener';
import type { RelayFront, RelayState, RemoteLink, RemoteSecrets, TailnetFront } from './ports';

/** Opens what one reach needs, and gives one way to close all of it (L24 §5.1). */

export interface FrontDeps {
  clock: Clock;
  secrets: RemoteSecrets;
  random: RandomBytes;
  hostname(): string;
  shell: ListenerOptions['shell'];
  tailnet?: TailnetFront | undefined;
  relay?: RelayFront | undefined;
  accept(link: RemoteLink, keys: KeyPair): void;
  relayChanged(state: RelayState, why?: KodaError): void;
  /** Nobody waits for an answer: the relay may come later. */
  patient: boolean;
  bindTo?: ListenerOptions['bindTo'];
  aliveMs?: number;
}
export interface Front {
  readonly address: Address;
  readonly certificate: ServerCertificate | undefined;
  /**
   * `lan`: another certificate when the time of this one is nearly over. `tailscale`: false when its
   * address is gone and the front has to open again.
   */
  renew(): Promise<boolean>;
  /** The network changed. Only a relay has something to do. */
  nudge(): void;
  close(): Promise<void>;
}

async function openRelay(config: ReachConfig, keys: KeyPair, deps: FrontDeps): Promise<Front> {
  const { relay } = deps;
  if (!relay || config.relayUrl === null) throw new KodaError('remote.relay_unreachable');
  const { origin } = await relay.start({
    url: config.relayUrl,
    roomKey: await relayRoomKey(config.relayUrl, deps.secrets, deps.random),
    patient: deps.patient,
    accept: (link) => deps.accept(link, keys),
    changed: deps.relayChanged,
  });
  return {
    address: { origin, hosts: [], secure: true },
    certificate: undefined,
    renew: () => Promise.resolve(true),
    nudge: () => relay.nudge(),
    close: () => relay.stop(),
  };
}

export async function openFront(
  config: ReachConfig,
  keys: KeyPair,
  deps: FrontDeps,
): Promise<Front> {
  if (config.reach === 'relay') return openRelay(config, keys, deps);
  const { tailnet } = deps;
  if (config.reach === 'tailscale' && !tailnet) throw new KodaError('remote.tailscale_unavailable');

  let certificate =
    config.reach === 'lan' ? await certificateFor(localName(deps.hostname()), deps) : undefined;
  // Until Tailscale said its name nothing is ours, so every request gets 421.
  let address = addressOf(config, config.port, deps.hostname()) ?? {
    origin: '',
    hosts: [],
    secure: true,
  };
  const rules: GateRules = {
    get address() {
      return address;
    },
    outside: config.reach === 'lan',
    clientHeader: config.reach === 'tunnel' ? config.tunnelClientHeader : null,
    tailnet: config.reach === 'tailscale',
  };
  const listener = await openListener({
    binds: bindsOf(config.reach),
    port: config.port,
    certificate,
    rules,
    rooms: createRooms(deps.clock),
    shell: deps.shell,
    clock: deps.clock,
    accept: (link) => deps.accept(link, keys),
    ...(deps.bindTo ? { bindTo: deps.bindTo } : {}),
    ...(deps.aliveMs === undefined ? {} : { aliveMs: deps.aliveMs }),
  });
  if (config.reach === 'tailscale' && tailnet) {
    try {
      address = fronted(await tailnet.up(config.port));
    } catch (error) {
      await listener.close();
      // It can have done half of it. The first problem is the one to tell.
      await tailnet.down().catch(() => undefined);
      throw error;
    }
  }
  return {
    get address() {
      return address;
    },
    get certificate() {
      return certificate;
    },
    async renew() {
      if (config.reach === 'tailscale') return (await tailnet?.check()) ?? true;
      if (!certificate) return true;
      const next = await certificateFor(certificate.name, deps);
      if (next.fingerprint === certificate.fingerprint) return true;
      certificate = next;
      listener.renew(next);
      return true;
    },
    nudge: () => undefined,
    async close() {
      try {
        await listener.close();
      } finally {
        if (config.reach === 'tailscale') await tailnet?.down();
      }
    },
  };
}
