import type { StatusSnapshotEntity } from '@koda/contracts/entities/status';
import type {
  DevicePlatform,
  DeviceView,
  PairingProgress,
  PairingState,
  RelayLinkState,
  RemoteReach,
  RemoteServerState,
  RemoteStatus,
} from '@koda/contracts/views/remote';
import { fail, fixtureId } from '../kernel';
import type { MockState } from '../state';

const MINUTE = 60_000;
const DAY = 1_440 * MINUTE;
export const PAIRING_MS = 5 * MINUTE;
/** The phone of the demo reads a code this long after it was drawn. */
export const CLAIM_MS = 4_000;

/** `remote.*` settings, as `remote.configure` names them. */
export interface RemoteValues {
  reach: RemoteReach;
  port: number;
  publicOrigin: string | null;
  tunnelClientHeader: string | null;
  relayUrl: string | null;
  keepAwake: boolean;
  deviceLifetimeDays: number | null;
}
export const SETTING_OF = {
  reach: 'remote.reach',
  port: 'remote.port',
  publicOrigin: 'remote.publicOrigin',
  tunnelClientHeader: 'remote.tunnelClientHeader',
  relayUrl: 'remote.relay.url',
  keepAwake: 'remote.keepAwake',
  deviceLifetimeDays: 'remote.deviceLifetimeDays',
} as const satisfies Record<keyof RemoteValues, string>;

export type MockDevice = Omit<DeviceView, 'state' | 'stranded' | 'current'> & {
  revoked: boolean;
  /** The address that it was paired with. */
  origin: string;
};
export interface MockPairing extends PairingProgress {
  origin: string;
  /** The room of this host, and not the one of this computer. */
  hostId?: string;
}

const FINAL: readonly PairingState[] = ['approved', 'rejected', 'expired'];
export const isFinal = (state: PairingState) => FINAL.includes(state);

/** At a host a device reads and answers, and nothing else (L24b §5.18.1). */
export function checkScopes(scopes: readonly string[]): void {
  if (scopes.some((scope) => scope !== 'read' && scope !== 'approve')) fail('rpc.invalid_input');
}

/** The way in from other devices, as the mock keeps it (L24). */
export class MockRemote {
  server: RemoteServerState = 'off';
  relay: RelayLinkState = 'off';
  origin: string | null = null;
  /** What the person has to do in Tailscale, while the switch stays on (L24 §5.1). */
  error: RemoteStatus['error'];
  readonly devices = new Map<string, MockDevice>();
  readonly pairings = new Map<string, MockPairing>();
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly state: MockState,
    demo: boolean,
  ) {
    if (!demo) return;
    const { kernel } = state;
    const at = (ms: number) => new Date(kernel.now() + ms).toISOString();
    const add = (slug: string, row: Omit<MockDevice, 'id' | 'revoked' | 'pairedAt'>) => {
      const id = fixtureId('dev', slug);
      this.devices.set(id, { ...row, id, revoked: false, pairedAt: at(-12 * DAY) });
    };
    add('phone', {
      name: 'iPhone 17',
      platform: 'ios',
      scopes: ['read', 'chat', 'approve'],
      notifications: true,
      confirmOnDevice: true,
      webauthnRegistered: true,
      lastSeenAt: at(-6 * MINUTE),
      lastSource: '100.84.12.9',
      expiresAt: null,
      origin: 'https://this-mac.tail-demo.ts.net',
    });
    add('tablet', {
      name: 'Galaxy Tab',
      platform: 'android',
      scopes: ['read', 'chat'],
      notifications: false,
      confirmOnDevice: false,
      webauthnRegistered: false,
      lastSeenAt: at(-31 * DAY),
      lastSource: '192.168.1.40',
      expiresAt: at(-DAY),
      origin: 'https://this-mac.local:7319',
    });
  }

  values(): RemoteValues {
    const read = (key: keyof RemoteValues) => this.state.setting(SETTING_OF[key]);
    return Object.fromEntries(
      (Object.keys(SETTING_OF) as (keyof RemoteValues)[]).map((key) => [key, read(key)]),
    ) as unknown as RemoteValues;
  }
  enabled(): boolean {
    return this.state.setting('remote.enabled') === true;
  }

  changed(): number {
    for (const listener of [...this.listeners]) listener();
    this.state.kernel.change('settings', null, 'invalidate');
    this.state.kernel.change('devices', null, 'invalidate');
    this.state.kernel.change('status', null, 'invalidate');
    return this.state.kernel.change('remote', null, 'invalidate');
  }
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  live(): MockPairing | undefined {
    return [...this.pairings.values()].find((row) => !isFinal(row.state));
  }
  /** The switch of that host went off, or the host is given up. */
  revokeOfHost(hostId: string): void {
    const live = this.live();
    if (live?.hostId === hostId) live.state = 'expired';
    for (const device of this.devices.values()) if (device.hostId === hostId) device.revoked = true;
    this.changed();
  }
  /** The time of a code is up, another one starts, or the server stops. */
  endLive(): void {
    const row = this.live();
    if (!row) return;
    row.state = 'expired';
    this.changed();
  }
  /** What the phone does after it read the code. */
  claim(name = 'Pixel 11', platform: DevicePlatform = 'android'): void {
    const row = this.live();
    if (row?.state !== 'open') return;
    Object.assign(row, { state: 'claimed', name, platform, sas: '418207' });
    this.changed();
  }

  /** L22 §3.1: absent until somebody set remote access up. */
  snapshot(): StatusSnapshotEntity['remote'] {
    const enabled = this.enabled();
    if (!enabled && this.devices.size === 0) return undefined;
    return { enabled, state: this.server, devicesConnected: 0 };
  }
}
