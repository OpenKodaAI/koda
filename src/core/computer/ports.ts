import type { Readable } from 'node:stream';
import type {
  DriverActivity,
  DriverPoint,
  InputBackend,
  PointerButton,
} from '@koda/contracts/computer-driver';
import type { ComputerSessionView } from '@koda/contracts/entities/computer';
import type { COMPUTER_DRIVERS } from '@koda/contracts/entities/computer-events';
import type { Principal } from '@koda/contracts/principal';
import type {
  ComputerActionClass,
  ComputerEndReason,
  ComputerKind,
  ComputerPause,
} from '@koda/contracts/views';
import type { Display } from '@koda/contracts/computer-bridge';
import type { BridgeParams, BridgeResult, CoreToMainMethod } from '@koda/contracts/host-bridge';

/**
 * Ports of computer use (L23, M9 breakdown §3.3), frozen with contract 0.10. An owner adds methods
 * to its port. It does not rename or remove one that another package reads.
 */

// ---------------------------------------------------------------------------------------------
// The session

/** Who acts and where. `hostId` is null for this computer. */
export interface ComputerActor {
  runId: string;
  sessionId: string;
  conversationId: string;
  agentId: string;
  hostId: string | null;
  /** L09 §5.14: no desktop session, and each pointer or keyboard action of a page asks. */
  unattended: boolean;
}

/** One action of an open session. `run` is the only part that touches the page or the screen. */
export interface ComputerAction<T> {
  class: ComputerActionClass;
  /** `click`, `type`: the name in the session log. */
  name: string;
  /** For the session log. A fill gives the reference and the field, never the value. */
  params: Readonly<Record<string, unknown>>;
  /** The call in the log. Its row in the chat shows the class (L08 §9.1). */
  stepId?: string | undefined;
  run(step: ActionStep): Promise<T>;
}
export interface ActionStep {
  signal: AbortSignal;
  /**
   * Between two parts of a long action: rejects when the session was stopped, paused or taken over
   * and when the person moved the pointer or pressed a key (L23 §5.4, §5.7).
   */
  checkpoint(): Promise<void>;
  /**
   * A new picture for the model, for a tool that shows one. It is the picture of the action in the
   * session log. `region` is a part of the screen, in the coordinates of the model (`zoom`).
   */
  picture(options?: { region?: PictureRegion }): Promise<ActionPicture>;
  /**
   * A coordinate of the model as a point of the driver (L23 §5.3). Rejects with
   * `computer.out_of_bounds`, and the third time in a row ends the session with `failed`.
   */
  point(at: { x: number; y: number }): DriverPoint;
  /** Where the pointer is on the picture of the model, or null. Null for a browser. */
  cursor(): Promise<{ x: number; y: number } | null>;
  /** Types at most `MAX_TYPED` characters in parts, with a checkpoint between two of them. */
  type(text: string): Promise<void>;
  /**
   * The driver of a desktop session. It rejects once the session stopped, was paused or was taken
   * over. A browser session has none and rejects with `computer.unsupported`.
   */
  readonly input: Omit<InputDriver, 'type'>;
}

/** Two corners in the coordinates of the model. */
export type PictureRegion = readonly [x0: number, y0: number, x1: number, y1: number];

export interface ActionPicture {
  bytes: Uint8Array;
  mime: 'image/png' | 'image/webp' | 'image/jpeg';
  widthPx: number;
  heightPx: number;
}

/** The state machine of L23 §4.1. No other code changes the state of a session. */
export interface ComputerSessions {
  /**
   * The live session of the run for this kind, or a new one. A desktop session waits for its
   * approval here. Rejects with `computer.busy` when the engine has to hold the run.
   */
  open(input: {
    actor: ComputerActor;
    kind: ComputerKind;
    driver: (typeof COMPUTER_DRIVERS)[number];
    signal: AbortSignal;
  }): Promise<ComputerSessionView>;
  /**
   * Checks the state, the limits and the person, stores the pictures, runs the action and writes
   * `computer.action`. The decision of L09 is already made.
   */
  act<T>(computerSessionId: string, action: ComputerAction<T>): Promise<T>;
  /** The session waits for the person. Resolves when they are done, rejects when it ends. */
  takeOver(
    computerSessionId: string,
    request: {
      reasonKey: string;
      /** In the words of the agent. Only the card shows it. */
      reason?: string;
      url?: string;
      signal: AbortSignal;
    },
  ): Promise<{ takenOverMs: number }>;
  takeOverDone(computerSessionId: string, by: Principal): Promise<ComputerSessionView>;
  pause(computerSessionId: string, cause: ComputerPause): void;
  resume(computerSessionId: string, by: Principal): Promise<ComputerSessionView>;
  /** Resolves after no action can touch the page or the screen any more. */
  end(computerSessionId: string, reason: ComputerEndReason): Promise<void>;
  /** Without a filter: every session of this Core (kill switch, hotkey). Returns how many ended. */
  endAll(
    reason: ComputerEndReason,
    filter?: { runId?: string; hostId?: string; kind?: ComputerKind },
  ): Promise<number>;
  get(computerSessionId: string): ComputerSessionView | undefined;
  live(filter?: { runId?: string; conversationId?: string }): readonly ComputerSessionView[];
  /** The person denied a call of this session, for the replay. Nothing was done. */
  denied(computerSessionId: string, call: Omit<ComputerAction<unknown>, 'run'>): void;
}

/** What L09 needs to decide one call (L23 §5.5). Read again after an answer (R4449). */
export interface ActionFacts {
  facts(input: {
    runId: string;
    kind: ComputerKind;
    class: ComputerActionClass;
    /** The registrable domain of the page, or the exact host when there is none (R4448). */
    domain?: string;
    /** The names found in the word list of L23 §5.5, in the order of the list. */
    escalation?: readonly ('spend' | 'send' | 'publish' | 'delete')[];
  }): {
    /** Step 14 of L09: every taint of the run is what this session saw. */
    computerOwnObservationOnly: boolean;
    askEveryAction: boolean;
    /** "Allow for this session" already covers the call. */
    granted: boolean;
    grantOffered: boolean;
  };
  /** An answer with "Allow for this session". It ends with the session. */
  grant(computerSessionId: string, grant: { class: ComputerActionClass; domain?: string }): void;
}

// ---------------------------------------------------------------------------------------------
// The browser

export interface BrowserLease {
  contextId: string;
  profileId: string;
  headless: boolean;
  /** Closes the pages of the run. The context closes later, when nobody used it for a while. */
  release(): Promise<void>;
}

export interface BrowserEngine {
  /** One context for each profile, three in all, and pages of its own for each run (L23 §5.1). */
  acquire(input: {
    actor: ComputerActor;
    profileId: string;
    signal: AbortSignal;
  }): Promise<BrowserLease>;
  /** A context with a session in one of these states is not idle. */
  setInUse(contextId: string, computerSessionId: string, inUse: boolean): void;
  contextsOf(profileId: string): number;
  /** Closes every page of these runs, or of all. Resolves within a second or gives up. */
  closeAll(filter?: { runId?: string }): Promise<void>;
  status(): {
    engineInstalled: boolean;
    installable: boolean;
    installing: { pct: number } | null;
    installFailed: boolean;
    channels: readonly ('chrome' | 'msedge')[];
  };
  install(signal: AbortSignal): Promise<void>;
}

/** Profiles of `browser_profiles` and their folders (L23 §5.2). */
export interface BrowserProfiles {
  /** The profile that the setting of the agent names. An agent's own profile is made here. */
  forAgent(agentId: string, hostId: string | null): Promise<{ id: string; dir: string }>;
  exists(profileId: string): boolean;
  removeOfAgent(agentId: string): Promise<void>;
}

/** L03 and L23 §5.9: one value for one approved fill. Nothing else in the module sees a value. */
export interface VaultFill {
  /**
   * The same rules as `resolve` for the frame that holds the field now, before the person is asked.
   * It decrypts nothing. `label` is the name that the person gave the entry.
   */
  check(input: {
    agentId: string;
    ref: string;
    field: 'username' | 'password' | 'totp';
    frameOrigin: string;
  }): { label: string };
  /**
   * `frameOrigin` is the origin of the frame that holds the field. Rejects with
   * `browser.credential_origin_mismatch` when the entry does not name it. Primes the redactor of
   * `scopeId`, which the caller releases when the page closes or goes to another origin.
   */
  resolve(input: {
    agentId: string;
    ref: string;
    field: 'username' | 'password' | 'totp';
    frameOrigin: string;
    scopeId: string;
    /** The tool call. A host finds the value that came for it. */
    callId?: string;
  }): Promise<string>;
  /**
   * Only on a host, which has no vault (L23 §5.11): asks the desktop for the value of one field,
   * and has it for `work` alone. It takes as long as the person there needs, so nothing of the
   * browser is held before `work` begins. `origin` is the one of the page around the frame.
   */
  asking?<T>(
    input: {
      ref: string;
      field: 'username' | 'password' | 'totp';
      origin: string;
      frameOrigin: string;
      runId: string;
      callId: string;
      signal: AbortSignal;
    },
    work: () => Promise<T>,
  ): Promise<T>;
  /** With the release of the scope in the redactor. */
  forget(scopeId: string): void;
}

// ---------------------------------------------------------------------------------------------
// The desktop

/**
 * L23 §5.4: moves the pointer and presses the keys, in the unit of the driver. `robotjs`, the
 * Wayland portal, `uinput`, `koda-desk` and the fake of the tests implement it.
 */
export interface InputDriver {
  readonly backend: InputBackend;
  cursor(): Promise<DriverPoint | null>;
  move(to: DriverPoint): Promise<void>;
  click(at: DriverPoint, button: PointerButton, count: 1 | 2 | 3): Promise<void>;
  down(at: DriverPoint, button: PointerButton): Promise<void>;
  up(at: DriverPoint, button: PointerButton): Promise<void>;
  drag(from: DriverPoint, to: DriverPoint): Promise<void>;
  scroll(at: DriverPoint, dx: number, dy: number): Promise<void>;
  /** At most `TYPE_CHUNK` characters. */
  type(text: string, delayMs: number): Promise<void>;
  key(chord: readonly string[]): Promise<void>;
  /** Every button and every modifier goes up. */
  releaseAll(): Promise<void>;
  activity(): Promise<DriverActivity>;
}

export type DesktopCall = Extract<CoreToMainMethod, `computer.${string}` | 'os.idleTime'>;

/** Main, behind the bridge of L01 §3.6: screens, pictures, the indicator and the panel. */
/**
 * How a driver went without a stop. `died`: it crashed, hung or talked nonsense, and only that counts
 * against desktop use (L23 §6). `ended`: the person ended the sharing, the portal went away or the
 * screens changed, so its stream is over.
 */
export type DriverEnd = 'died' | 'ended';

export interface DesktopHost {
  call<M extends DesktopCall>(method: M, params: BridgeParams<M>): Promise<BridgeResult<M>>;
  /**
   * Starts the driver process, or takes the one that runs, and opens its input device. The points
   * of the driver are pixels of `display`. A portal asks the person here, and
   * `computer.permission_missing` is their no.
   */
  driver(backend: InputBackend, display: Display): Promise<InputDriver>;
  /** The session ends with `failed`, whatever the reason. */
  onDriverLost(listener: (how: DriverEnd) => void): () => void;
  onDisplaysChanged(listener: () => void): () => void;
  /** The Stop of the sign on the screen of a host. Main tells the one of this computer itself. */
  onStopped?(listener: () => void): () => void;
}

// ---------------------------------------------------------------------------------------------
// Pictures

/** A picture before it is encoded: raw BGRA of a screen, or PNG or JPEG of a page. */
export type RawFrame =
  | { format: 'bgra'; data: Uint8Array; widthPx: number; heightPx: number }
  | { format: 'encoded'; data: Uint8Array };

/** The declaration of L04 §2.6 for the model that reads the picture. */
export interface ScreenshotLimits {
  maxWidth: number;
  maxHeight: number;
  maxPixels: number;
}

export interface FrameStore {
  /**
   * Scales by L23 §5.3 and encodes on a worker. `stored` is WebP and belongs to the session.
   * `forModel` is what the provider takes. `scale` turns a coordinate of the model into a pixel.
   */
  save(input: {
    computerSessionId: string;
    frame: RawFrame;
    limits: ScreenshotLimits;
    modelFormat: 'png' | 'webp' | 'jpeg';
  }): Promise<{
    stored: string;
    forModel: Uint8Array;
    widthPx: number;
    heightPx: number;
    scale: number;
  }>;
  /** A small JPEG of the last picture for `computer.live`. It is not stored. */
  preview(computerSessionId: string): Promise<{ jpeg: Uint8Array; at: string } | null>;
  /** Releases every second of the older frames above 500 MB (L23 §5.10). */
  thin(computerSessionId: string): void;
  /** The daily job of `computer.frames.retentionDays`. */
  releaseExpired(): number;
}

// ---------------------------------------------------------------------------------------------
// What the module reads from others

/** L14, L09: a download becomes a file of the run and a tainted artifact. */
export interface DownloadSink {
  save(input: {
    actor: ComputerActor;
    suggestedName: string;
    sourceUrl: string;
    content: Readable;
    maxBytes: number;
  }): Promise<{ artifactId: string; path: string }>;
}

/** L06, L09, L10, L25: how a session changes the run that owns it. */
export interface ComputerRuns {
  /** `running`, or the wait that the person must end. */
  setWaiting(runId: string, waiting: 'approval' | 'input' | null): void;
  holdExpired(runId: string): void;
  /** Every source of the taint of the run (L09 §5.15). */
  taintSources(runId: string): readonly { kind: string; ref: string | null }[];
  markSeen(runId: string, computerSessionId: string): void;
}
