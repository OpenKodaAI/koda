import type { EventName, EventPayload } from '@koda/contracts/events';
import type { BridgeParams, BridgeResult, CoreToMainMethod } from '@koda/contracts/host-bridge';
import type { Principal } from '@koda/contracts/principal';
import type { SettingKey, SettingValue } from '@koda/contracts/settings';
import type { WriteTx } from '../db';

/**
 * Ports of the settings module (L26): what it offers to the rest of the Core and what it needs
 * from the host and from other modules. Implementations of other modules are injected in
 * `core/api/compose.ts`.
 */

// ---------------------------------------------------------------------------------------------
// Offered

/** One committed setting write (`settings.changed`, L26 §3). */
export interface SettingChange {
  key: SettingKey;
  scope: 'workspace' | 'device';
  /** Whose value changed: `local-desktop` or `device:<id>` for device keys; the writer otherwise. */
  principal: Principal;
}

/** Typed setting reads for every later module (L26 §5.1: "setting `<key>`"). */
export interface Settings {
  /** The value of `key` (its registry default when no row exists). Device keys use `principal`. */
  get<K extends SettingKey>(key: K, principal?: Principal): Promise<SettingValue<K>>;
  /** Called after each committed write; returns the unsubscribe function. */
  subscribe(listener: (change: SettingChange) => void): () => void;
}

/** The local profile (L26 §2.3). */
export interface ProfileReader {
  get(): Promise<{ id: 'usr_local'; name: string; email: string | null }>;
}

// ---------------------------------------------------------------------------------------------
// Needed from the host

/** Core → main calls (L01 §3.6); structurally the api's `HostBridge`. */
export interface HostCalls {
  call<M extends CoreToMainMethod>(method: M, params: BridgeParams<M>): Promise<BridgeResult<M>>;
}

/** `git config --global` values (L26 §5.3); `null` when unset. Same shape as the api port. */
export interface GitConfig {
  globalUser(): Promise<{ name: string | null; email: string | null }>;
}

export interface OsUserInfo {
  username: string;
  fullName: string | null;
  homeDir: string;
}

/** The OS account (L26 §5.3). Same shape as the api port. */
export interface OsUser {
  info(): Promise<OsUserInfo>;
}

/**
 * What `app.about` reports about the build (L29 build manifest). Until L29's manifest exists the
 * composition root passes what it really knows and `unknown` for the rest.
 */
export interface BuildInfo {
  version: string;
  commit: string | null;
  buildDate: string | null;
  channel: string;
  signingTrack: 'signed' | 'unsigned';
  updateMode: 'install' | 'notify' | 'off';
  electron: string | null;
  chromium: string | null;
  node: string;
  os: string;
  arch: string;
  schemaVersion: string | null;
}

/** Data-directory folders (`app.about`, `app.revealPath`, §5.8 workspace-folder rules). */
export interface AppFolders {
  dataDir: string;
  logsDir: string;
  crashDir: string;
  /** The folder that a package brings. Absent in a build of the source. */
  resourcesDir?: string;
}

// ---------------------------------------------------------------------------------------------
// Needed from other modules (faked until they land)

/** L10: who the workspace lead is and where agents write. */
export interface AgentDirectory {
  outputFolder?(id: string): string;
  /** The workspace lead (setting `workspace.leadAgentId`, else the starter lead), or `null`. */
  workspaceLead(): Promise<string | null>;
  /** The first agent created, or `null` with no agents. */
  firstAgent(): Promise<string | null>;
  /** Absolute output folders of every agent (§5.8: a workspace folder may not be inside one). */
  outputFolders(): Promise<readonly string[]>;
  /** Ids of the non-archived agents (L10 §5.11: the only valid `workspace.leadAgentId` values). */
  liveAgents(): Promise<readonly string[]>;
}

/** L06: the DM with an agent, created or reused (`cnv_` id). */
export interface Conversations {
  openDm(agentId: string): Promise<{ id: string }>;
}

/** L06 (M3): runs that are active now. Always 0 in M1. */
export interface ActiveRuns {
  count(): number;
}

/**
 * M (L03 §5.14, L09 §2.5) through compose: the workspace `guardrails.*` rows are covered. A write
 * is signed in its own transaction while the vault is unlocked; while it is locked a narrowing goes
 * to the overlay and a widening fails `vault.locked`. Absent in unit tests (rows stay unsigned).
 */
export interface SettingsCoveredWrites {
  covers(key: string): boolean;
  read(key: string): unknown;
  unlocked(): boolean;
  prepare(changes: readonly { key: string; op: 'update' | 'delete' }[]): Promise<unknown>;
  /** Signs the stored row of `key` (`settings.mac`). */
  sign(tx: WriteTx, key: string, ticket: unknown): void;
  /** Commits a ticket whose changes sign no row (a key reset to its default is deleted). */
  apply(tx: WriteTx, ticket: unknown): void;
  /** True when `next` allows no more than `previous` (the entry's `narrower`). */
  narrows(key: string, previous: unknown, next: unknown): boolean;
  /** Overlay row for `key` while locked (§5.14 item 1). */
  narrow(tx: WriteTx, key: string, value: unknown, by: Principal): void;
}

/** The events this module emits on the in-process bus (L26 §3, `stored: false`). */
export type SettingsEventName = Extract<
  EventName,
  'settings.changed' | 'profile.changed' | 'onboarding.completed'
>;

export type EmitEvent = <N extends SettingsEventName>(name: N, payload: EventPayload<N>) => void;
