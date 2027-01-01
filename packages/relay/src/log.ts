import type { Clock } from './clock';

/**
 * What the relay says about itself: words of this file, numbers and statuses (L24 §5.8). There is no
 * way to hand it a path, a header, an address, a room or anything that somebody sent.
 */

export type Counted =
  | 'core.attached'
  | 'core.refused'
  | 'core.ended'
  | 'device.opened'
  | 'device.verified'
  | 'device.pushed_out'
  | 'device.timed_out'
  | 'device.over_limit'
  | 'device.too_often'
  | 'device.slow'
  | 'request.failed';
export type Fact =
  'listening' | 'stopping' | 'stopped' | 'certificate_reloaded' | 'certificate_not_reloaded';

export interface Log {
  count(what: Counted): void;
  webhook(status: number): void;
  fact(what: Fact, numbers?: Readonly<Record<string, number>>): void;
  /** Writes what is counted and not yet written. */
  flush(): void;
}

const EVERY_MS = 60_000;

export function createLog(clock: Clock, write: (line: string) => void): Log {
  const counts = new Map<string, number>();
  let cancel: (() => void) | undefined;
  const line = (event: string, numbers: Readonly<Record<string, number>>) =>
    write(JSON.stringify({ at: new Date(clock.now()).toISOString(), event, ...numbers }));
  function flush(): void {
    cancel?.();
    cancel = undefined;
    if (counts.size === 0) return;
    line('counts', Object.fromEntries(counts));
    counts.clear();
  }
  function add(name: string): void {
    counts.set(name, (counts.get(name) ?? 0) + 1);
    cancel ??= clock.setTimer(EVERY_MS, flush);
  }
  return {
    count: add,
    webhook: (status) => add(`webhook.${status.toString()}`),
    fact: (what, numbers = {}) => line(what, numbers),
    flush,
  };
}
