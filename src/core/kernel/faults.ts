/**
 * Named crash-injection points (M3 breakdown §2.6), generalising `secrets`' `fault?.(name)`. An
 * owner calls `faults.hit('<point>')` at the named place; production passes `noFaults`, tests pass
 * `recordingFaults` or `faultsFromEnv` (test builds read `KODA_FAULTS=<point>:exit|throw` so a real
 * Core process can be crashed at a point, L06 AC 40).
 */

export const FAULT_POINTS = [
  'tool.afterStarted',
  'tool.beforeFinished',
  'log.afterAppend',
  'rowMac.afterStep1',
  'rowMac.afterStep2',
  'seal.beforeAnchor',
  'approval.beforeResolve',
] as const;
export type FaultPoint = (typeof FAULT_POINTS)[number];

export interface FaultPoints {
  hit(point: FaultPoint): void;
  /** A topic whose changes the feed leaves out (`KODA_FAULTS=feed.<topic>:drop`, L28 AC 4). */
  drops?(topic: string): boolean;
}

export const noFaults: FaultPoints = { hit: () => undefined };

/** The error a `throw` fault raises; tests match on it. */
export class InjectedFault extends Error {
  constructor(readonly point: FaultPoint) {
    super(`injected fault at ${point}`);
    this.name = 'InjectedFault';
  }
}

export type FaultAction = 'exit' | 'throw';

/**
 * Parses `KODA_FAULTS` (`point:action` or `feed.<topic>:drop`, comma-separated). Unknown points or actions are ignored, so
 * a typo can never turn a production path into a crash. Call only when `__KODA_TEST_HOOKS__`.
 */
export function faultsFromEnv(raw: string | undefined, exit: (code: number) => void): FaultPoints {
  const actions = new Map<string, FaultAction>();
  const silent = new Set<string>();
  for (const entry of (raw ?? '').split(',')) {
    const [point, action] = entry.trim().split(':');
    if (point?.startsWith('feed.') && action === 'drop') silent.add(point.slice('feed.'.length));
    if (point && (FAULT_POINTS as readonly string[]).includes(point)) {
      if (action === 'exit' || action === 'throw') actions.set(point, action);
    }
  }
  if (actions.size === 0 && silent.size === 0) return noFaults;
  return {
    hit(point) {
      const action = actions.get(point);
      if (action === 'exit') exit(137);
      if (action === 'throw') throw new InjectedFault(point);
    },
    ...(silent.size > 0 ? { drops: (topic: string) => silent.has(topic) } : {}),
  };
}

/** Tests: records every point reached and throws at the armed ones. */
export function recordingFaults(armed: readonly FaultPoint[] = []): FaultPoints & {
  readonly hits: FaultPoint[];
} {
  const hits: FaultPoint[] = [];
  return {
    hits,
    hit(point) {
      hits.push(point);
      if (armed.includes(point)) throw new InjectedFault(point);
    },
  };
}
