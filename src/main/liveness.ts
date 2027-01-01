import {
  MISSED_PONGS_LIMIT,
  PING_INTERVAL_MS,
  type CoreToMainMethod,
} from '@koda/contracts/host-bridge';
import { KodaError } from '@koda/contracts/errors';
import type { MainClock } from './crash-history';
import type { CoreChild } from './supervisor-ports';

export interface Pinger {
  /** Any reply from the Core: the last ping was answered. */
  pong(): void;
  cancel(): void;
}

/**
 * Pings a ready Core every 5 s; once 3 ping intervals (15 s) pass without a pong it is killed
 * (SIGKILL), which the supervisor then counts as a crash (L01 §4.1). Each tick counts one interval
 * without an answer; any pong resets the count.
 */
export function startPinging<P>(deps: {
  clock: MainClock;
  child: CoreChild<P>;
  log(message: string): void;
}): Pinger {
  let missed = 0;
  let nextId = 1;
  let cancel: () => void = () => undefined;
  const schedule = (): void => {
    cancel = deps.clock.setTimer(PING_INTERVAL_MS, () => {
      missed += 1;
      if (missed >= MISSED_PONGS_LIMIT) {
        deps.log(`core missed ${MISSED_PONGS_LIMIT} pongs; killing it`);
        return deps.child.kill();
      }
      deps.child.post({ type: 'call', id: nextId++, method: 'ping', params: {} });
      schedule();
    });
  };
  schedule();
  return {
    pong: () => void (missed = 0),
    cancel: () => cancel(),
  };
}

/** Answers one Core → main call with main's result or error (L01 §3.6). */
export async function answerCall<P>(
  child: CoreChild<P>,
  call: { id: number; method: CoreToMainMethod; params: unknown },
  handle: (method: CoreToMainMethod, params: unknown) => Promise<unknown>,
): Promise<void> {
  try {
    const result = await handle(call.method, call.params);
    child.post({ type: 'reply', id: call.id, ok: true, result });
  } catch (error) {
    // Main's own failures carry no text: an OS error may echo what it was given.
    const koda =
      error instanceof KodaError ? error : new KodaError('core.internal', { detail: call.method });
    child.post({ type: 'reply', id: call.id, ok: false, error: koda.toJSON() });
  }
}
