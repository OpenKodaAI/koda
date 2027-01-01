import type { ID, ISODate } from './common';

/** What the interface shows of remote access (L24 §3, §9). Zod-free. */

export const REMOTE_REACHES = ['local', 'tailscale', 'tunnel', 'lan', 'relay'] as const;
export type RemoteReach = (typeof REMOTE_REACHES)[number];
/** L24 §4.1. */
export const REMOTE_SERVER_STATES = ['off', 'starting', 'listening', 'error', 'stopping'] as const;
export type RemoteServerState = (typeof REMOTE_SERVER_STATES)[number];
export const RELAY_LINK_STATES = ['off', 'attached', 'connecting', 'error'] as const;
export type RelayLinkState = (typeof RELAY_LINK_STATES)[number];
export const DEVICE_PLATFORMS = ['ios', 'android', 'macos', 'windows', 'linux', 'other'] as const;
export type DevicePlatform = (typeof DEVICE_PLATFORMS)[number];
/** L24 §4.2. */
export const PAIRING_STATES = ['open', 'claimed', 'approved', 'rejected', 'expired'] as const;
export type PairingState = (typeof PAIRING_STATES)[number];

export interface RemoteStatus {
  enabled: boolean;
  state: RemoteServerState;
  reach: RemoteReach;
  /** Addresses a device can open. Empty while the server is off. */
  urls: string[];
  port: number;
  publicOrigin?: string;
  tunnelClientHeader?: string;
  keepAwake: boolean;
  /** Null: a device stays until somebody removes it. */
  deviceLifetimeDays: number | null;
  /** `lan` only. */
  tls?: { fingerprint: string; expiresAt: ISODate };
  /**
   * Present while an address of a relay is set. `roomId` is what its owner starts the relay with, and
   * is absent until the vault was open once. `off`: remote access does not use the relay now.
   */
  relay?: { url: string; roomId?: string; state: RelayLinkState };
  connections: number;
  vapidPublicKey?: string;
  error?: { key: string; params?: Record<string, string | number> };
}

export interface DeviceView {
  id: ID;
  name: string;
  platform: DevicePlatform;
  scopes: ('read' | 'chat' | 'approve' | 'manage' | 'observe')[];
  state: 'active' | 'expired' | 'revoked';
  notifications: boolean;
  confirmOnDevice: boolean;
  webauthnRegistered: boolean;
  pairedAt: ISODate;
  lastSeenAt: ISODate | null;
  lastSource: string | null;
  /** Null: it has no end. */
  expiresAt: ISODate | null;
  /** The device that asks. */
  current: boolean;
  /** Its address is not the one Koda answers on now, so it cannot connect (L24 §5.1). */
  stranded?: boolean;
  /** The host whose own room it joined (R4482). Absent for this computer. */
  hostId?: ID;
}

/** `remote.pairing.result` and the dialog on this computer. */
export interface PairingProgress {
  pairingId: ID;
  state: PairingState;
  expiresAt: ISODate;
  /** The six digits both screens show. Only this computer and the device that claimed read them. */
  sas?: string;
  name?: string;
  platform?: DevicePlatform;
  deviceId?: ID;
}
