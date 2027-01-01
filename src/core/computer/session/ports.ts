import type { InputBackend } from '@koda/contracts/computer-driver';
import type { ComputerSessionView, ComputerStatus } from '@koda/contracts/entities/computer';
import type { COMPUTER_EVENT_PAYLOADS } from '@koda/contracts/entities/computer-events';
import type { EventPayload } from '@koda/contracts/events';
import type { Principal } from '@koda/contracts/principal';
import type { DesktopSupport } from '@koda/contracts/views';
import type * as z from 'zod';
import type { ChangeFeed, Db, WriteTx } from '../../db';
import type { Clock, IdGenerator, Logger } from '../../kernel';
import type { Frames } from '../frames';
import type { PersonWatch } from './person';
import type {
  BrowserLease,
  ComputerActor,
  ComputerRuns,
  DesktopHost,
  RawFrame,
  ScreenshotLimits,
} from '../ports';

/** What the sessions need. `core/api/compose/m9-sessions*.ts` connects it. */

/** The ids of a payload as plain strings. The schema of the event checks them. */
type Plain<T> = { [K in keyof T]: T[K] extends `${string}_${string}` ? string : T[K] };

export type SessionLogType = keyof typeof COMPUTER_EVENT_PAYLOADS;
export type SessionLogPayload<T extends SessionLogType> = Plain<
  z.input<(typeof COMPUTER_EVENT_PAYLOADS)[T]>
>;
type SessionNews = Extract<keyof ComputerNews, string>;
export interface ComputerNews {
  'computer.session_started': EventPayload<'computer.session_started'>;
  'computer.session_ended': EventPayload<'computer.session_ended'>;
  'computer.takeover_requested': EventPayload<'computer.takeover_requested'>;
  'computer.takeover_ended': EventPayload<'computer.takeover_ended'>;
  'computer.permission_missing': EventPayload<'computer.permission_missing'>;
  'computer.user_input_detected': EventPayload<'computer.user_input_detected'>;
}

/** The session log of L06 and the events of L18. */
export interface SessionRecords {
  log<T extends SessionLogType>(
    tx: WriteTx,
    actor: Pick<ComputerActor, 'runId' | 'sessionId'> & { stepId?: string | undefined },
    type: T,
    principal: Principal,
    payload: SessionLogPayload<T>,
  ): void;
  publish<N extends SessionNews>(
    tx: WriteTx,
    name: N,
    principal: Principal,
    payload: Plain<ComputerNews[N]>,
    /** Null: of the computer, not of a run. */
    runId: string | null,
  ): void;
  /**
   * The block of the session in the chat (L23 §9), in the transaction of the change. `started` makes
   * it when the run has an open reply. Without `lastFrame` the picture stays.
   */
  show(
    tx: WriteTx,
    view: ComputerSessionView,
    options?: { started?: boolean; lastFrame?: string | undefined },
  ): void;
}

export type DesktopPermissions = ComputerStatus['desktop']['permissions'];

/** Main's half of desktop use, as the start of a session and the status read it. */
export interface DesktopPlatform {
  /** `process.platform`: macOS counts in points. */
  platform: string;
  support(): DesktopSupport;
  backend(): InputBackend;
  /** The way to the screen is known. False: a Wayland desktop gave no answer yet (R5203). */
  known(): boolean;
  /** The system accepted the stop hotkey (L23 §5.7). */
  hotkeyRegistered(): boolean;
  /**
   * The flags of the system. With `test`, a granted one passes the self-test or is `stale`, and a
   * Wayland desktop is asked again.
   */
  permissions(options: { test: boolean }): Promise<DesktopPermissions>;
  host: DesktopHost;
  /** The driver of a host sees itself what its person does. Absent: L23 §5.7 finds it here. */
  person?(watch: { scale(): number; onPerson(): void }): PersonWatch;
}

/** The approval that starts a desktop session (L23 §5.5). Only `local-desktop` answers it. */
export interface StartApproval {
  /**
   * Raises it and holds the run meanwhile. An aborted signal cancels it. `expired` left the run
   * held `approval-expired`.
   */
  ask(input: {
    actor: ComputerActor;
    computerSessionId: string;
    /** The run already read something from elsewhere. */
    asksEveryAction: boolean;
    signal: AbortSignal;
  }): Promise<'allowed' | 'denied' | 'expired'>;
}

/** The browser as a session uses it. */
export interface SessionBrowser {
  /** Before each action, because an idle browser can close between two. */
  acquire(actor: ComputerActor, signal: AbortSignal): Promise<BrowserLease>;
  setInUse(contextId: string, computerSessionId: string, inUse: boolean): void;
  /** The page as it is. Null when the run has no page yet. */
  capture(runId: string, signal: AbortSignal): Promise<RawFrame | null>;
  /** The address of the page in front, with no secret in it. Undefined without a page. */
  address(runId: string): string | undefined;
  close(runId: string): Promise<void>;
}

/** `computer.*` (L26). */
export interface SessionSettings {
  desktopEnabled(): boolean;
  desktopMaxMinutes(): number;
  desktopMaxActions(): number;
  typeDelayMs(): number;
  browserMaxMinutes(): number;
  takeOverMinutes(): number;
}

/** The declaration of L04 §2.6 for the model of the run. */
export interface PictureNeeds {
  limits: ScreenshotLimits;
  modelFormat: 'png' | 'webp' | 'jpeg';
}

export interface SessionDeps {
  db: Db;
  feed: Pick<ChangeFeed, 'append'>;
  clock: Clock;
  ids: IdGenerator;
  logger: Logger;
  records: SessionRecords;
  runs: ComputerRuns;
  frames: Frames;
  browser: SessionBrowser;
  /** Absent: this Core has no screen. */
  desktop?: DesktopPlatform;
  /** The screen of a host without a Core of its own (L23 §5.11). */
  desktopOn?(hostId: string): DesktopPlatform | undefined;
  approval: StartApproval;
  settings: SessionSettings;
  pictureFor(runId: string): PictureNeeds;
  agentName(agentId: string): string;
}
