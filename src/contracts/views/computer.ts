import type { ID, ISODate } from './common';

/** What the interface shows of the browser and of computer use (L23 §3, §9). Zod-free. */

export const COMPUTER_KINDS = ['browser', 'desktop'] as const;
export type ComputerKind = (typeof COMPUTER_KINDS)[number];

/** L23 §4.1. */
export const COMPUTER_STATES = [
  'starting',
  'active',
  'awaiting_approval',
  'taken_over',
  'paused',
  'ended',
] as const;
export type ComputerState = (typeof COMPUTER_STATES)[number];

export const COMPUTER_END_REASONS = [
  'completed',
  'stopped_by_user',
  'hotkey',
  'user_input',
  'timeout',
  'action_limit',
  'failed',
  'run_ended',
] as const;
export type ComputerEndReason = (typeof COMPUTER_END_REASONS)[number];

export const COMPUTER_PAUSES = ['user_input', 'display_changed'] as const;
export type ComputerPause = (typeof COMPUTER_PAUSES)[number];

/** What an action does to the page or the screen, which decides whether it asks (L23 §5.5). */
export const COMPUTER_ACTION_CLASSES = [
  'observe',
  'navigate',
  'pointer',
  'keyboard',
  'credential',
  'upload',
  'download',
  'system',
  'takeover',
] as const;
export type ComputerActionClass = (typeof COMPUTER_ACTION_CLASSES)[number];

export const COMPUTER_PERMISSIONS = ['screen', 'accessibility'] as const;
export type ComputerPermission = (typeof COMPUTER_PERMISSIONS)[number];

/** `stale`: the system says granted and the self-test fails (L23 §5.4). */
export const COMPUTER_PERMISSION_STATES = [
  'granted',
  'stale',
  'denied',
  'not-determined',
  'restricted',
  'unsupported',
] as const;
export type ComputerPermissionState = (typeof COMPUTER_PERMISSION_STATES)[number];

/** `wayland-no-portal`: only the `uinput` opt-in is left. `unavailable`: this Core has no screen. */
export const DESKTOP_SUPPORT = [
  'native',
  'wayland-portal',
  'wayland-no-portal',
  'unavailable',
] as const;
export type DesktopSupport = (typeof DESKTOP_SUPPORT)[number];

export const BROWSER_ENGINES = ['playwright-chromium', 'chrome', 'msedge'] as const;
export type BrowserEngineId = (typeof BROWSER_ENGINES)[number];

export const BROWSER_PROFILE_KINDS = ['shared', 'agent', 'named'] as const;
export type BrowserProfileKind = (typeof BROWSER_PROFILE_KINDS)[number];

export const BROWSER_PROFILE_CHANGES = ['created', 'renamed', 'cleared', 'deleted'] as const;

/** Why the person has to act in the page. */
export interface ComputerTakeover {
  reasonKey: string;
  /** The reason in the words of the agent. */
  reason?: string;
  url?: string;
  requestedAt: ISODate;
  expiresAt: ISODate;
}

export interface ComputerSessionView {
  id: ID;
  kind: ComputerKind;
  state: ComputerState;
  agentId: ID;
  runId: ID;
  conversationId: ID;
  profileId?: ID;
  /** The machine whose browser or screen it is. Absent: this one. */
  hostId?: ID;
  /** The page that a live browser shows, without what the log may not keep either. */
  url?: string;
  /** The run read something from elsewhere, so each click and key asks (L23 §5.5). */
  askEveryAction: boolean;
  actionCount: number;
  startedAt: ISODate;
  /** Only while `paused`. */
  pausedBy?: ComputerPause;
  /** Only while `taken_over`. */
  takeover?: ComputerTakeover;
  endedAt?: ISODate;
  endReason?: ComputerEndReason;
}

export interface BrowserProfileView {
  id: ID;
  kind: BrowserProfileKind;
  /** Only of a `named` profile. The others take their name from the agent or from the locale. */
  name?: string;
  agentId?: ID;
  hostId?: ID;
  engine: BrowserEngineId;
  /** As of the last time the browser closed. */
  sizeBytes: number;
  lastUsedAt?: ISODate;
  /** The folder is not on this computer, as after a restore. */
  missing: boolean;
  /** An open browser uses it, so it cannot be cleared or deleted. */
  inUse: boolean;
}
