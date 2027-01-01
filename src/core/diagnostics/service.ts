import { AsyncIteratorClass } from '@orpc/contract';
import type { KodaOutputs } from '@koda/contracts/rpc';
import type { ReleaseServices } from '@koda/contracts/rpc/connection-service';
import { eventBuffer, type Clock } from '../kernel';
import type { PerfMonitor, PerfSample } from './ports';

/** A reader that is this many seconds behind goes on with what is there. */
const LIVE_MAX = 60;
type Live = KodaOutputs['diagnostics']['perfLive'];
type Frame = Live extends AsyncIterable<infer F> ? F : never;

export interface DiagnosticsDeps {
  clock: Clock;
  monitor: PerfMonitor;
  changeSeq(): number;
}

/** `diagnostics.*` (L27 §3). */
export function createDiagnosticsService({ clock, monitor, changeSeq }: DiagnosticsDeps) {
  const live = eventBuffer<PerfSample>(clock, LIVE_MAX);
  let head = 0;
  monitor.onSample((sample) => {
    head += 1;
    live.push(sample);
  });

  /** The newest sample at once, then each new one. */
  function watch(signal?: AbortSignal) {
    const newest = monitor.samples().at(-1);
    const from = head;
    const rest = live.read(from, signal);
    let told = newest === undefined;
    return new AsyncIteratorClass<Frame, void>(
      async () => {
        if (told || newest === undefined) return rest.next();
        told = true;
        return { done: false, value: { type: 'snapshot' as const, value: newest, cursor: from } };
      },
      async () => void (await rest.return()),
    );
  }

  return {
    services: {
      perf: () => ({ samples: monitor.samples(), slow: monitor.slow() }),
      perfLive: (_input, { signal }) => watch(signal),
      mark({ name, atMs }) {
        monitor.mark({ name, atMs });
        return { value: { ok: true }, changeSeq: changeSeq() };
      },
    } satisfies NonNullable<ReleaseServices['diagnostics']>,
    close: live.close,
  };
}
