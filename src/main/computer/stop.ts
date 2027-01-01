export type StoppedBy = 'hotkey' | 'indicator' | 'kill-switch';

/** Main's own way to end computer use (L23 §5.7). It works while the Core is blocked. */
export interface StopPath {
  /** A second one while the first runs is the same one. */
  stop(by: StoppedBy): Promise<void>;
  /** The Core ended with a live desktop session: nothing stays pressed. */
  coreGone(): Promise<void> | undefined;
}

/** The time the Core has to answer before main ends the browsers itself. */
export const CORE_ANSWER_MS = 1_000;

export function createStopPath(deps: {
  /** Kills before it returns, then lets go with a fresh process. */
  stopDriver(): Promise<void>;
  driving(): boolean;
  /** The sign and the panel go. */
  closeWindows(): void;
  sessionLive(): boolean;
  /** `computer.stopped`. Rejects when the Core did not answer in time or is gone. */
  tellCore(by: StoppedBy, limitMs: number): Promise<unknown>;
  killBrowsers(): void;
  log(message: string): void;
}): StopPath {
  let running: Promise<void> | undefined;

  async function run(by: StoppedBy): Promise<void> {
    // First, and before anything that could fail or wait.
    const released = deps.stopDriver();
    deps.closeWindows();
    // Not after the release: a browser has one second from the key.
    const told = deps.tellCore(by, CORE_ANSWER_MS).catch(() => {
      deps.log('the Core did not answer the stop; ending the browsers');
      deps.killBrowsers();
    });
    await Promise.all([released, told]);
  }

  return {
    stop(by) {
      running ??= run(by).finally(() => {
        running = undefined;
      });
      return running;
    },
    coreGone() {
      if (!deps.sessionLive() && !deps.driving()) return undefined;
      const released = deps.stopDriver();
      deps.closeWindows();
      return released;
    },
  };
}
