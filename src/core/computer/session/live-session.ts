import type { Display } from '@koda/contracts/computer-bridge';
import type { DriverPoint } from '@koda/contracts/computer-driver';
import type { ComputerAction, BrowserLease, ComputerActor, InputDriver } from '../ports';
import type { PersonWatch } from './person';
import type { DesktopPlatform } from './ports';
import type { StoredSession } from './rows';
import { KodaError } from '../../kernel';

/** What the Core holds in memory of a session that has not ended. The row has the rest. */
export interface LiveSession {
  readonly id: string;
  readonly actor: ComputerActor;
  readonly kind: StoredSession['kind'];
  row: StoredSession;
  /** Aborted with the error of the session when it ends. */
  readonly stop: AbortController;
  /** One action at a time. */
  tail: Promise<void>;
  /** The action whose event is not written yet. */
  action?: RunningAction;
  /** Every call into the page or the driver that has not returned. */
  readonly inside: Set<Promise<unknown>>;
  lease?: BrowserLease;
  /** Whose screen it is, from the first look on. */
  platform?: DesktopPlatform;
  desktop?: { display: Display; driver: InputDriver; person: PersonWatch };
  /** The screens changed while the session could not pause (L23 §4.1). */
  screensChanged: boolean;
  /** Coordinates outside the picture, one after another. */
  missed: number;
  /** `clock.monotonic()`, as `startedAt` below. */
  capturedAt: number | null;
  /** Approvals of the run that wait for an answer. */
  readonly approvals: Set<string>;
  /** Called after each change of the state. */
  readonly watchers: Set<() => void>;
  readonly timers: Set<() => void>;
  /** The call that waits for the person at a pause. */
  waitsForResume: boolean;
  /** `open` has not returned yet. */
  opening: boolean;
  closing?: Promise<void>;
}

export interface RunningAction extends Pick<
  ComputerAction<unknown>,
  'class' | 'name' | 'params' | 'stepId'
> {
  startedAt: number;
  /** The work was called, so the page or the screen can have changed. */
  began: boolean;
  before?: string;
  after?: string;
  /** Where the driver left the pointer. */
  target: DriverPoint | null;
}

export function newLiveSession(row: StoredSession, actor: ComputerActor): LiveSession {
  return {
    id: row.id,
    actor,
    kind: row.kind,
    row,
    stop: new AbortController(),
    tail: Promise.resolve(),
    inside: new Set(),
    screensChanged: false,
    missed: 0,
    capturedAt: null,
    approvals: new Set(),
    watchers: new Set(),
    timers: new Set(),
    waitsForResume: false,
    opening: true,
  };
}

/** Why no action may touch the page or the screen now. */
export function refusal(live: LiveSession): KodaError | undefined {
  switch (live.row.state) {
    case 'ended':
      return new KodaError('computer.ended', {
        params: live.row.end_reason ? { reason: live.row.end_reason } : {},
      });
    case 'taken_over':
      return new KodaError('computer.taken_over');
    case 'paused':
      return new KodaError('computer.paused');
    default:
      return undefined;
  }
}

export function assertActive(live: LiveSession): void {
  const error = refusal(live);
  if (error) throw error;
}

/** Resolves when `test` holds. Rejects when the session ends first. */
export function until(live: LiveSession, test: () => boolean): Promise<void> {
  return new Promise((resolve, reject) => {
    const check = () => {
      const over = live.row.state === 'ended';
      if (!over && !test()) return;
      live.watchers.delete(check);
      const error = over ? refusal(live) : undefined;
      if (error) reject(error);
      else resolve();
    };
    live.watchers.add(check);
    check();
  });
}

/** The result of `work`, or the error of the session as soon as it ends. */
export async function orEnd<T>(live: LiveSession, work: Promise<T>): Promise<T> {
  const { signal } = live.stop;
  const tracked = work.then(
    () => undefined,
    () => undefined,
  );
  live.inside.add(tracked);
  void tracked.then(() => live.inside.delete(tracked));
  let off: () => void = () => undefined;
  const ended = new Promise<never>((_, reject) => {
    const fail = () => reject(signal.reason as Error);
    if (signal.aborted) fail();
    else signal.addEventListener('abort', fail, { once: true });
    off = () => signal.removeEventListener('abort', fail);
  });
  try {
    return await Promise.race([work, ended]);
  } finally {
    off();
  }
}
