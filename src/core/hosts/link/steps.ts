import { isKodaError, KodaError } from '../../kernel';
import type { CoreSession, HostHello, Parting, ReconnectStep } from './ports';

/** The order after the handshake (L24b §5.28). The first step is the handshake itself. */
export const RECONNECT_ORDER: Readonly<Record<ReconnectStep['number'], string>> = {
  2: 'policy',
  3: 'installs',
  4: 'runs',
  5: 'events',
  6: 'deferred',
  7: 'dispatching',
  8: 'credentials',
  9: 'answers',
  10: 'closes',
  11: 'outbox',
};

/** Up to here the steps read. After them, work goes to the host. */
const READ = 6;

export interface ReconnectSteps {
  add(step: ReconnectStep): void;
  /** What ends the work there and reads the rest of it, when Koda leaves a host (§5.23). */
  parting(work: Parting): void;
  run(session: CoreSession, hello: HostHello): Promise<void>;
  /** Nothing goes to this host any more. */
  last(session: CoreSession, hello: HostHello): Promise<void>;
  all(): readonly ReconnectStep[];
}

/** Two packages may share a number. Then they run in the order in which they were given. */
export function createReconnectSteps(): ReconnectSteps {
  const steps: ReconnectStep[] = [];
  const partings: Parting[] = [];
  const alive = ({ signal }: CoreSession) => {
    if (signal.aborted) throw new KodaError('host.offline');
  };
  return {
    add(step) {
      steps.push(step);
      steps.sort((a, b) => a.number - b.number);
    },
    parting: (work) => void partings.push(work),
    async run(session, hello) {
      for (const step of steps) {
        alive(session);
        await step.run(session, hello);
      }
    },
    async last(session, hello) {
      for (const step of steps) {
        if (step.number > READ) continue;
        alive(session);
        await step.run(session, hello);
      }
      for (const part of partings) {
        alive(session);
        await part(session);
      }
      alive(session);
    },
    all: () => steps,
  };
}

const PAGE_RETRIES = 3;

/** A page that was only late is asked again. Everything else ends the link (L24b §5.28). */
export async function page<T>(ask: () => Promise<T>): Promise<T> {
  for (let left = PAGE_RETRIES; ; left -= 1) {
    try {
      return await ask();
    } catch (error) {
      if (left === 0 || !isKodaError(error) || error.code !== 'rpc.timeout') throw error;
    }
  }
}
