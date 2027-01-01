import { KodaError, Waker } from '../../kernel';
import type { CoreSession } from '../link/ports';
import { isTransport } from '../runs/link';
import type { OnStep } from '../jobs';
import type { CoreUpdateDeps } from './ports';

/** How often a Core that works is asked whether it is done, and how long a stop may take. */
const ASK_MS = 15_000;
const STOP_MS = 60_000;

/** What a person wants of an update. It may change while the update waits. */
export interface Turn {
  /** "Stop runs and update now" (L24b §5.22). */
  stopRuns: boolean;
  /** A person repairs what does not answer, so nobody can be asked first. */
  repair: boolean;
}

/**
 * Whether a Core has work that an update would cut. `system.v1` says it, so a Core of any version
 * can be asked. A run that is held or paused goes on after the update, so it is no reason to wait.
 */
async function isBusy({ call }: Pick<CoreSession, 'call'>): Promise<boolean> {
  const { items } = await call.system.v1.listRuns({ states: ['running', 'waiting', 'queued'] });
  return items.length > 0;
}

const unlessTransport = (error: unknown): void => {
  if (!isTransport(error)) throw error;
};

/** Nobody knows while the link of the Core breaks or is slow. It is asked again. */
async function ask(session: CoreSession): Promise<'busy' | 'free' | 'unknown'> {
  try {
    return (await isBusy(session)) ? 'busy' : 'free';
  } catch (error) {
    if (isTransport(error)) return 'unknown';
    throw error;
  }
}

export function createIdle({ cores, clock }: Pick<CoreUpdateDeps, 'cores' | 'clock'>) {
  const waiting = new Map<string, Waker<'changed'>>();
  const session = (hostId: string) => cores.current(hostId) ?? cores.frozen(hostId);
  const off = cores.onStatus((hostId) => waiting.get(hostId)?.notify('changed'));

  return {
    /** Whether the Core has work now, as far as it can be asked. */
    async works(hostId: string): Promise<boolean> {
      const link = session(hostId);
      return link !== undefined && (await ask(link)) === 'busy';
    },
    /** Whoever waits looks again now. */
    wake: (hostId: string) => waiting.get(hostId)?.notify('changed'),

    /** Returns when nothing is at work on the host. The turn may change while this waits. */
    async free(
      hostId: string,
      turn: Turn,
      on: { step: OnStep; waits(): void },
      signal: AbortSignal,
    ) {
      const waker = new Waker<'changed'>(clock);
      waiting.set(hostId, waker);
      let stopped: number | undefined;
      try {
        for (;;) {
          const link = session(hostId);
          const found = link ? await ask(link) : 'unknown';
          // One that never started has nothing at work.
          const dead = cores.status(hostId).state === 'core_down' || turn.repair;
          if (found === 'free' || (!link && dead)) return;
          on.waits();
          const stops = link !== undefined && turn.stopRuns;
          on.step(stops ? 'stop_runs' : 'waiting', null);
          if (stops && found === 'busy') {
            stopped ??= clock.now();
            if (clock.now() - stopped > STOP_MS) throw new KodaError('host.busy');
            await link.call.system.v1.stopRuns({}).catch(unlessTransport);
            if ((await ask(link)) === 'free') return;
          }
          await waker.wait(stops ? 1_000 : ASK_MS, signal);
          signal.throwIfAborted();
        }
      } finally {
        waiting.delete(hostId);
      }
    },
    stop: off,
  };
}
