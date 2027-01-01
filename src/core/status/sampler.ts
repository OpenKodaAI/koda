import { KodaError, type CancelTimer, type Clock, type Logger } from '../kernel';
import type { ProcessOwners, ProcessProbe } from '../processes';
import { measure, type Baseline, type Metrics } from './metrics';
import type { AppMetrics } from './ports';

/**
 * Processor and memory of Koda while someone looks (L22 §4.1, §5.3): every 15 s with a visible
 * bar, every 2 s with the memory list open, never otherwise.
 */

export type SamplerMode = 'stopped' | 'background' | 'detail';

export const BACKGROUND_MS = 15_000;
export const DETAIL_MS = 2_000;
/** A longer pass is thrown away and the next one waits twice as long. A shorter one halves that. */
export const SLOW_MS = 500;
/**
 * The slowest pace. The window calls a sample old after 45 s, or 30 s with the memory list open, so
 * a slow machine still has a number as long as its passes succeed (R4675).
 */
export const MAX_WAIT_MS = { background: 40_000, detail: 20_000 } as const;
/** Enough for the slowest pace of both, and few enough good passes to come back from it. */
const MAX_FACTOR = 16;

export interface SamplerDeps {
  clock: Clock;
  logger: Logger;
  probe: ProcessProbe;
  owners: ProcessOwners;
  app: AppMetrics;
  corePid: number;
  cores: () => number;
  /** A sample arrived, or the values became unknown. */
  changed(): void;
  online(value: boolean): void;
}

export interface Sampler {
  setMode(mode: SamplerMode): void;
  /** Null until the first sample, and after two failures in a row. */
  current(): (Metrics & { sampledAt: number }) | null;
  /** When the last good sample was taken, also after its values became unknown. */
  sampledAt(): number | null;
  /** One sample now, for a list that somebody asked for while nothing samples. */
  once(): Promise<void>;
  stop(): void;
}

export function createSampler(deps: SamplerDeps): Sampler {
  const { clock, probe, app, owners, corePid } = deps;
  let mode: SamplerMode = 'stopped';
  let metrics: (Metrics & { sampledAt: number }) | null = null;
  let sampledAt: number | null = null;
  let baseline: Baseline | null = null;
  let failures = 0;
  let factor = 1;
  let cancel: CancelTimer | undefined;
  let running: Promise<void> | undefined;
  let abort = new AbortController();
  let stopped = false;

  async function pass(signal: AbortSignal): Promise<void> {
    await probe.open(signal);
    const from = clock.now();
    const children = owners.running();
    // One after the other: a failure of the first must not leave the second at work.
    const electron = await app.read(signal);
    const tree = await probe.tree([corePid, ...children.map(({ pid }) => pid)], signal);
    signal.throwIfAborted();
    const at = clock.now();
    const took = at - from;
    if (electron) deps.online(electron.online);
    factor = took > SLOW_MS ? Math.min(factor * 2, MAX_FACTOR) : Math.max(factor / 2, 1);
    if (took > SLOW_MS)
      throw new KodaError('core.internal', { detail: `the sample took ${String(took)} ms` });
    const measured = measure({
      at,
      corePid,
      cores: Math.max(1, deps.cores()),
      electron: electron?.processes ?? null,
      tree,
      owners: children,
      previous: baseline,
    });
    ({ baseline } = measured);
    metrics = { ...measured.metrics, sampledAt: at };
    sampledAt = at;
    failures = 0;
    deps.changed();
  }

  function sample(): Promise<void> {
    if (running) return running;
    const { signal } = abort;
    const task = pass(signal)
      .catch((error: unknown) => {
        if (signal.aborted) return;
        failures += 1;
        if (failures !== 2) return;
        deps.logger.warn('process metrics are not available', { error });
        metrics = null;
        baseline = null;
        deps.changed();
      })
      .finally(() => {
        if (running === task) running = undefined;
        if (!signal.aborted) schedule();
      });
    running = task;
    return task;
  }

  function schedule(): void {
    cancel?.();
    cancel = undefined;
    if (stopped) return;
    if (mode === 'stopped') return probe.close();
    const base = mode === 'detail' ? DETAIL_MS : BACKGROUND_MS;
    const wait = Math.min(base * factor, MAX_WAIT_MS[mode]);
    cancel = clock.setTimer(wait, () => void sample());
  }

  return {
    setMode(next) {
      if (stopped || next === mode) return;
      const slower = mode === 'detail' && next === 'background';
      mode = next;
      if (next === 'stopped') {
        abort.abort();
        abort = new AbortController();
        running = undefined;
        // The time that nobody watched is not a span that a percentage can describe.
        baseline = null;
        factor = 1;
        schedule();
      } else if (slower) {
        if (!running) schedule();
      } else {
        cancel?.();
        cancel = undefined;
        void sample();
      }
    },
    current: () => metrics,
    sampledAt: () => sampledAt,
    once: () => sample(),
    stop() {
      stopped = true;
      abort.abort();
      cancel?.();
      cancel = undefined;
      probe.close();
    },
  };
}
