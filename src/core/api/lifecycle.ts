import type { CoreState } from '@koda/contracts/host-bridge';
import type { ResolvedProcedureMeta } from '@koda/contracts/procedure-meta';
import { KodaError } from '../kernel';

/**
 * The Core lifecycle of L01 §4.2. `booting` → `ready` when the host reports `ready`; `suspended`
 * while the OS sleeps; `draining` from `prepareShutdown` (or a signal, or main gone) until the
 * drain finishes; `closing` while the database closes. Transitions not in the table are ignored.
 */
export interface Lifecycle {
  readonly state: CoreState;
  ready(): void;
  suspend(): boolean;
  resume(): boolean;
  /** `ready`/`suspended`/`booting` → `draining`; false when already draining or closing. */
  drain(): boolean;
  close(): void;
  /** Called on every transition with the new state. */
  onChange(listener: (state: CoreState) => void): () => void;
}

const TRANSITIONS: Readonly<Record<CoreState, readonly CoreState[]>> = {
  booting: ['ready', 'draining', 'closing'],
  ready: ['suspended', 'draining', 'closing'],
  suspended: ['ready', 'draining', 'closing'],
  draining: ['closing'],
  closing: [],
};

export function createLifecycle(initial: CoreState = 'booting'): Lifecycle {
  let state = initial;
  const listeners = new Set<(state: CoreState) => void>();
  const move = (next: CoreState): boolean => {
    if (!TRANSITIONS[state].includes(next)) return false;
    state = next;
    for (const listener of [...listeners]) listener(next);
    return true;
  };
  return {
    get state() {
      return state;
    },
    ready: () => void move('ready'),
    suspend: () => move('suspended'),
    resume: () => move('ready'),
    drain: () => move('draining'),
    close: () => void move('closing'),
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/**
 * The draining gate (L01 §4.2): while the Core is `draining` or `closing`, a command not tagged
 * `allowedWhileDraining` fails `core.shutting_down` (retryable). Queries and streams still run.
 */
export function assertAccepting(lifecycle: Lifecycle, meta: ResolvedProcedureMeta): void {
  if (meta.kind !== 'command' || meta.allowedWhileDraining) return;
  if (lifecycle.state === 'draining' || lifecycle.state === 'closing') {
    throw new KodaError('core.shutting_down');
  }
}
