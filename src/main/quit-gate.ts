import {
  isActive,
  MAIN_TO_CORE_CALLS,
  parseBridgeResult,
  type Activity,
} from '@koda/contracts/host-bridge';

interface QuitActivitySource {
  readonly activity: Activity | undefined;
  callCore(
    method: 'activity.read',
    params: Record<string, never>,
    timeoutMs: number,
  ): Promise<unknown>;
}

/** A run can start or finish inside the tray notification's debounce period. */
export async function readQuitActivity(source: QuitActivitySource): Promise<Activity | undefined> {
  const method = 'activity.read';
  try {
    const raw = await source.callCore(method, {}, MAIN_TO_CORE_CALLS[method].timeoutMs);
    const result = parseBridgeResult('main-to-core', method, raw);
    if (result.success) return result.data;
  } catch {
    // The Core may have exited while main was waiting for its response.
  }
  return source.activity;
}

/** L01 §5.5 default drain deadlines. */
export const QUIT_DEADLINE_MS = 15_000;
export const OS_SHUTDOWN_DEADLINE_MS = 5_000;

export type QuitTrigger = 'quit' | 'os-shutdown' | 'last-window-closed';

export type QuitDecision =
  | { kind: 'drain'; reason: 'quit' | 'os-shutdown'; deadlineMs: number }
  /** The three-button dialog: stop agents and quit · keep running in background · cancel. */
  | { kind: 'ask' }
  /** Stay alive with no window, in the tray. */
  | { kind: 'stay-alive' }
  /** macOS: closing the last window keeps the app in the dock. */
  | { kind: 'stay-in-dock' };

/**
 * The stay-alive conditions of L01 §5.5: `active`, runs queued, held or waiting, an automation that
 * is on (L18), a remote server that listens (L24), or work on a host with a link (L24b). An unknown
 * activity (Core not running) keeps nothing alive.
 */
export function staysAlive(activity: Activity | undefined): boolean {
  if (!activity) return false;
  return (
    isActive(activity) ||
    activity.queuedRuns + activity.heldRuns + activity.waitingRuns > 0 ||
    activity.remoteListening === true ||
    activity.automationsEnabled === true ||
    (activity.hostRuns ?? 0) > 0
  );
}

export async function requestQuitDecision(
  trigger: QuitTrigger,
  platform: NodeJS.Platform,
  source: QuitActivitySource,
  readConfirmation: () => Promise<boolean>,
): Promise<QuitDecision> {
  const confirmClose = trigger === 'quit' ? await readConfirmation() : true;
  const activity = trigger === 'os-shutdown' ? undefined : await readQuitActivity(source);
  return decideQuit({ trigger, activity, confirmClose, platform });
}

/** The quit gate of L01 §5.5. `confirmClose` defaults to true when it cannot be read. */
export function decideQuit(input: {
  trigger: QuitTrigger;
  activity: Activity | undefined;
  confirmClose: boolean;
  platform: NodeJS.Platform;
}): QuitDecision {
  const { trigger, activity } = input;
  if (trigger === 'os-shutdown') {
    return { kind: 'drain', reason: 'os-shutdown', deadlineMs: OS_SHUTDOWN_DEADLINE_MS };
  }
  if (trigger === 'last-window-closed') {
    if (staysAlive(activity)) return { kind: 'stay-alive' };
    if (input.platform === 'darwin') return { kind: 'stay-in-dock' };
    return { kind: 'drain', reason: 'quit', deadlineMs: QUIT_DEADLINE_MS };
  }
  if (activity && isActive(activity) && input.confirmClose) return { kind: 'ask' };
  return { kind: 'drain', reason: 'quit', deadlineMs: QUIT_DEADLINE_MS };
}

export type QuitAnswer = 'stop' | 'keep-running' | 'cancel';

/** Buttons of the quit dialog, in order; `cancelId` is the last. */
export const QUIT_BUTTONS: readonly { answer: QuitAnswer; key: string }[] = [
  { answer: 'stop', key: 'shell.quit.stop' },
  { answer: 'keep-running', key: 'shell.quit.keepRunning' },
  { answer: 'cancel', key: 'shell.quit.cancel' },
];

/**
 * `powerMonitor` `shutdown` (Linux, macOS): no dialog, a 5 s drain (L01 §5.5). The event is held
 * with `preventDefault()` so the OS waits for the drain, which then quits the app itself. Electron
 * passes the event although its typings declare a listener without arguments, hence `unknown`.
 */
export function holdOsShutdown(
  event: unknown,
  gate: (trigger: QuitTrigger) => Promise<void>,
): void {
  const held = event as { preventDefault?: unknown } | null | undefined;
  if (typeof held?.preventDefault === 'function')
    (held as { preventDefault(): void }).preventDefault();
  void gate('os-shutdown');
}
