import type { MainClock } from './crash-history';

/** An installer that did not start ends nothing. */
const INSTALLER_MS = 10_000;

/** `restart` ends Koda as a quit does and starts it again. */
type LeaveReason = 'quit' | 'restart' | 'update' | 'os-shutdown';

interface LeaveDeps {
  clock: MainClock;
  /** `false`: the person stays. */
  flushAnswers(urgent: boolean): Promise<boolean>;
  stopCore(reason: Exclude<LeaveReason, 'restart'>, deadlineMs: number): Promise<void>;
  stopReports(): Promise<void>;
  updates: {
    prepareInstall(): Promise<boolean>;
    beforeQuit(): Promise<boolean>;
    launch(restart: boolean): Promise<void>;
    stop(): Promise<void>;
  };
  /** From here nothing holds the app. */
  leaving(): void;
  quit(): void;
  /** Arranges that Koda starts once it is gone. */
  startAgain(): void;
}

/** The end of the app after the quit gate (L01 §5.5): the Core drains, and an update goes in. */
export function createLeave(deps: LeaveDeps) {
  const { updates } = deps;
  let running: Promise<void> | undefined;
  let osShutdown = false;

  async function finish(reason: LeaveReason, deadlineMs: number): Promise<void> {
    const urgent = reason === 'os-shutdown';
    const started = deps.clock.monotonic();
    if (!(await deps.flushAnswers(urgent)) || (osShutdown && !urgent)) return;
    let install = reason === 'update';
    // After the person said yes, because it can put the new program in the place of this one. And
    // while the Core runs: afterwards nothing could tell the person that it failed.
    if (install && !(await updates.prepareInstall())) return;
    if (reason === 'quit') install = await updates.beforeQuit().catch(() => false);
    if (osShutdown && !urgent) return;
    // The OS gave the whole app one deadline, including this exchange.
    const remaining = urgent
      ? Math.max(1, deadlineMs - (deps.clock.monotonic() - started))
      : deadlineMs;
    try {
      const ends = [
        deps.stopCore(reason === 'restart' ? 'quit' : reason, remaining),
        deps.stopReports(),
      ];
      if (!install) ends.push(updates.stop().catch(() => undefined));
      await Promise.all(ends);
    } finally {
      // An installation ends the app itself. A system that shuts down gives no time for one.
      if (install && !osShutdown) {
        deps.leaving();
        deps.clock.setTimer(INSTALLER_MS, deps.quit);
        await updates.launch(reason === 'update').catch(deps.quit);
      } else {
        // A system that shuts down meanwhile wins.
        if (reason === 'restart' && !osShutdown) deps.startAgain();
        deps.quit();
      }
    }
  }

  const leave = (reason: LeaveReason, deadlineMs: number): Promise<void> => {
    if (running && (reason !== 'os-shutdown' || osShutdown)) return running;
    osShutdown = reason === 'os-shutdown';
    const attempt = finish(reason, deadlineMs).finally(() => {
      if (running === attempt) running = undefined;
    });
    running = attempt;
    return attempt;
  };
  return Object.defineProperty(leave, 'running', {
    get: () => running !== undefined,
  }) as typeof leave & { readonly running: boolean };
}
