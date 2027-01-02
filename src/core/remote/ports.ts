import type Database from 'better-sqlite3';
import type { DeviceScope } from '@koda/contracts/procedure-meta';
import type { Principal } from '@koda/contracts/principal';
import type { DevicePlatform } from '@koda/contracts/views/remote';
import type {
  DeviceChallenge,
  RefusedText,
  UserVerification,
} from '@koda/contracts/entities/remote';
import type { MessageParams } from '@koda/contracts/errors';
import type { WriteTx } from '../db';
import type { KodaError, RpcSocket } from '../kernel';

/**
 * Remote access (L24): what this module offers to the others and what it needs from them.
 *
 * Order of trust: a `RemoteLink` is a stranger, a `RemoteChannel` is a peer that proved a key, and
 * only its `principal` says what it may do.
 */

// --- Offered -------------------------------------------------------------------------------------

/**
 * One connection that carries whole messages, before anybody proved anything. The listener makes one
 * for each WebSocket, and the relay client (A3) one for each stream of a device. The same handshake
 * and the same limits run over both.
 */
export interface RemoteLink {
  /** L24 §5.7. `null` when no real source is known; then nothing is counted for it. */
  readonly source: string | null;
  /** The origin that the device stands on. It is part of the handshake. */
  readonly origin: string;
  /** When the connection began. A stranger has five seconds from here. */
  readonly openedAt: number;
  send(message: Uint8Array): void;
  /** Bytes that `send` took and the network did not. */
  readonly bufferedAmount: number;
  /**
   * Ends the connection. A peer that does not answer the close is cut off soon after. It has no word
   * for the peer: everybody on the way would read it (R4788).
   */
  close(code: number): void;
  onMessage(listener: (message: Uint8Array) => void): void;
  /** Once, whoever closed it. */
  onClose(listener: () => void): void;
  /**
   * The first message names a device that is or was the user's, or the phone that claimed the
   * pairing, and nothing proves it yet. False when too many wait like this: the connection is over (R4785).
   */
  named?(): boolean;
  /** The peer is a device of the user, or the phone that claimed the pairing (`stream-verified`). */
  verified?(): void;
}

/** What a device that lost its access hears, as `{ "refused": word }` in the channel (R4788). */
export type RefusedWord = RefusedText['refused'];

/** A connection whose peer proved its key. All of it is encrypted, whatever the reach is. */
export interface RemoteChannel {
  readonly id: string;
  readonly principal: Principal;
  readonly source: string | null;
  readonly openedAt: number;
  /** `device:<id>` only. */
  readonly deviceId: string | null;
  /** No further message goes in or out after this returns. */
  close(code: number, word?: RefusedWord): void;
}

export interface DeviceRecord {
  readonly id: string;
  readonly name: string;
  readonly platform: DevicePlatform;
  readonly origin: string;
  readonly scopes: readonly DeviceScope[];
  readonly state: 'active' | 'expired' | 'revoked';
  readonly notifications: boolean;
  readonly confirmOnDevice: boolean;
  readonly webauthnRegistered: boolean;
  readonly hostId: string | null;
  readonly pairedAt: number;
  readonly lastSeenAt: number | null;
  readonly lastSource: string | null;
  readonly expiresAt: number;
}

export interface DeviceRegistry {
  /** Every state is told, so that the caller can say why it refuses. */
  byKey(publicKey: Uint8Array): DeviceRecord | undefined;
  get(id: string): DeviceRecord | undefined;
  /** Empty for everybody who is not an active device now. The access check asks at each call. */
  scopesOf(principal: Principal): readonly DeviceScope[];
}

/** L02 §4.4 step 7 and L24 §5.13. */
export interface RemoteDevices {
  /** Revokes every device and closes its connections. For the wipe of all data. */
  revokeAll(): { revoked: number };
}

/** Works on closed databases, so it needs no running Core. */
export interface RestoreSeal {
  /**
   * Inside the transaction that seals `next`. `current` is null when it cannot be read: then every
   * device of the backup is revoked.
   */
  sealRestore(
    current: Database.Database | null,
    next: Database.Database,
    deps: { now: number; eventId(): string },
  ): { revoked: number };
  /** How many devices `sealRestore` would revoke. Writes nothing. For the native confirmation. */
  countRestore(current: Database.Database | null, next: Database.Database): number;
}

/**
 * What the owners of a device's other belongings do with it: push subscriptions and biometric
 * credentials (A2), rooms on hosts (C4).
 */
export interface DeviceParticipant {
  /** The desktop approved. What the phone registered on the pairing becomes the device's. */
  paired?(tx: WriteTx, pairingId: string, deviceId: string): void;
  revoked?(tx: WriteTx, deviceId: string): void;
  /** The connections are closed by now. Ends what lives in memory: input grants, verification. */
  ended?(deviceId: string, reason: 'revoked' | 'expired'): void;
}

/** L24 §5.10. L25 decides what is worth a push and when. */
export interface PushMessage {
  readonly itemId: string;
  readonly titleKey: string;
  /** The name of the agent at most. The rest is not sent. */
  readonly titleParams: MessageParams;
  /** A route of the app. */
  readonly href: string;
}
export interface RemotePush {
  /**
   * To every active device that wants notifications and has a subscription. A device that got one in
   * the last two minutes gets this one when they are over, unless a later one takes its place.
   * `delivered` counts what a push service took now. `wanted` is asked before one that waited goes.
   * `ended` says for each device what became of it, also when a later one spoke for it.
   */
  push(
    message: PushMessage,
    wanted?: () => boolean,
    ended?: (deviceId: string, delivered: boolean) => void,
  ): Promise<{ delivered: number }>;
}

/** What a desktop does with the devices of its hosts, which come in there and not here (L24b §5.18.1). */
export interface RoomBridge {
  start(
    input: {
      hostId: string;
      scopes: readonly DeviceScope[];
      expiresInDays?: number | null | undefined;
    },
    by: Principal,
  ): Promise<{ pairingId: `pai_${string}`; qr: string; url: string; expiresAt: string }>;
  /** The id of the new device. */
  approve(
    input: { pairingId: string; scopes: readonly DeviceScope[]; expiresInDays: number | null },
    by: Principal,
  ): Promise<string>;
  reject(pairingId: string): Promise<void>;
  /** Fails when a device of a host cannot have these. */
  checkScopes(scopes: readonly DeviceScope[]): void;
}

/** L24 §5.9. */
export interface RemoteVerify {
  /** Uses the challenge up, whatever the answer is. */
  check(deviceId: string, approvalId: string, proof: UserVerification): boolean;
}

/** The grants of the terminals (L24 §3.4), which live with the terminals (L20). */
export interface RemoteInput {
  grantFor(deviceId: string, terminalId: string): { until: string } | null;
  listForTerminal(terminalId: string): { deviceId: string; deviceName: string; until: string }[];
}

/** A call of a device that waits for the person (L24 §3.4). */
export interface ParkedCall {
  readonly principal: Principal;
  readonly path: string;
  /** Rows of the card. Nothing secret is in them. */
  readonly rows: readonly { labelKey: string; value: string }[];
  /** Says which call it is, so that a challenge is good for this one only. */
  readonly digest: string;
  /** Nobody waits any more: the connection ended, or the thing that the call is about did. */
  readonly signal: AbortSignal | undefined;
}
export type CallAnswer =
  | { answer: 'allow-once'; by: Principal }
  | { answer: 'deny'; by: Principal }
  /** `gone`: the device, the caller, the Core or the kill switch ended it. */
  | { answer: 'expired' | 'gone' };

/** What the API asks about a call of a device (L01 §5.9). Other principals pass. */
export interface DeviceCalls {
  /** Fails `remote.verification_required` for a device that waited too long (L24 §5.9). */
  checkOpen(principal: Principal, path: string): void;
  accepted(principal: Principal, path: string): void;
  /** The service behind this path raises the question by itself. */
  askedByOwner(path: string): boolean;
  /**
   * Comes back after a yes. Fails `remote.call_denied`, `remote.call_expired`, or
   * `rpc.rate_limited` for a device with too many questions.
   */
  ask(call: {
    principal: Principal;
    path: string;
    input: unknown;
    /** The same input in one spelling. */
    inputText: string;
    sensitive: boolean;
    signal: AbortSignal | undefined;
  }): Promise<void>;
}

/** What L09 asks about the device that made a call (`guardrails` `RemoteCalls`). */
export interface RemoteCallAnswers extends RemoteVerify {
  confirms(deviceId: string): boolean;
  challengeFor(deviceId: string, approvalId: string): DeviceChallenge | undefined;
  settled(
    approvalId: string,
    ended: { answer: string; by: Principal } | { answer: null; expired: boolean },
  ): void;
}

/** What L09 does for a parked call. It owns the approval; this module owns the call. */
export interface CallApprovals {
  raise(call: { deviceId: string; path: string; rows: ParkedCall['rows'] }): { approvalId: string };
  /** The call is over before anybody answered. */
  withdraw(approvalId: string): void;
  /** At the start: calls of the Core before this one. */
  withdrawAll(): void;
  /** Its view has something new to say. */
  touch(approvalId: string): void;
}

// --- Needed --------------------------------------------------------------------------------------

export type RemoteSecretName =
  'core_static_key' | 'tls_key' | 'vapid_private_key' | 'relay_room_key';

/** The keys of the Core, each in the vault under its own name (L24 §2.5). */
export interface RemoteSecrets {
  unlocked(): boolean;
  onUnlocked(listener: () => void): () => void;
  /** Undefined when it was never made. Throws while the vault is locked. */
  read(name: RemoteSecretName): string | undefined;
  /** Replaces the old value. */
  write(name: RemoteSecretName, value: string): Promise<unknown>;
}

/** The guarded way out to a push service (L03 §5.11, consumer `push`). */
export interface PushTransport {
  /** Refuses an address that `post` would refuse, and connects to nothing. */
  check(url: string): Promise<void>;
  post(
    url: string,
    request: { headers: Record<string, string>; body: Uint8Array },
  ): Promise<{ status: number }>;
}
/** Hands a channel to the API: calls come out of it, answers go into it. */
export interface RemoteRpc {
  attach(socket: RpcSocket, client: { clientId: string; principal: Principal }): void;
}

/** The files of the PWA (L30). A path that is not one of them is `404`. */
export interface RemoteShell {
  file(path: string): { bytes: Uint8Array; type: string } | undefined;
}

/**
 * `tailscale serve` (L24 §5.1). `up` fails with `remote.tailscale_unavailable` and a reason. It can have
 * done half of it then, and `down` takes that away.
 */
export interface TailnetFront {
  /** Maps the tailnet name to the loopback port and gives its origin, which can have a port. */
  up(port: number): Promise<string>;
  /** Why `up` would fail now, as far as Tailscale says it without a change. */
  obstacle(): Promise<KodaError | undefined>;
  /**
   * False when the address of `up` is not there any more: another account, another name, a reset.
   * Rejects with the reason `funnel` when it is open to the internet by now.
   */
  check(): Promise<boolean>;
  /** Removes only what Koda added, also in a run before this one. */
  down(): Promise<void>;
}
/** What Koda keeps about its mapping over restarts. It is read with a schema. */
export interface TailnetMemory {
  read(): unknown;
  write(record: { name: string; port: number; target: string | null }): void;
}

export type RelayState = 'attached' | 'connecting' | 'error';
/** The relay client. It gives each stream of a device to `accept` (L24 §5.8). */
export interface RelayFront {
  /**
   * `patient`: resolves at once and goes on trying, for the start of the Core. Otherwise the user
   * waits: it resolves when the room is there, and rejects after the first failure.
   */
  start(options: {
    url: string;
    roomKey: string;
    patient: boolean;
    accept(link: RemoteLink): void;
    /** After an error the client goes on trying on its own. `why` comes with every error. */
    changed(state: RelayState, why?: KodaError): void;
  }): Promise<{ origin: string }>;
  /** The network changed: look at once whether the connection still lives, or try again now. */
  nudge(): void;
  stop(): Promise<void>;
}

/** The webhooks of L18 that come over the relay (§5.8.1). */
export interface RelayWebhooks {
  /** `hooks/<token>` and `events/<token>` of every live token. Undefined: the user did not ask. */
  paths(): readonly string[] | undefined;
  /** Told before the vendor hears of a new path. */
  onChanged(listener: () => void): () => void;
  /** Every check of L18 §4.3. The result is the status for the vendor. */
  receive(request: {
    path: string;
    headers: Record<string, string>;
    body: Buffer;
  }): Promise<number>;
}
