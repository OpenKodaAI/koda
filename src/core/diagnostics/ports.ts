import type * as z from 'zod';
import type { PerfSampleSchema, SlowOperationSchema } from '@koda/contracts/entities/release';
import type { DbObserver } from '../db';

/** What the Core knows about its own speed (L27 §2, §5.3). In memory only. */

export type PerfSample = z.infer<typeof PerfSampleSchema>;
export type SlowOperation = z.infer<typeof SlowOperationSchema>;

/** A moment of the interface, in Unix time as the window gave it. */
export interface PerfMark {
  name: string;
  atMs: number;
}

export interface LoopDelay {
  p99Ms: number;
  maxMs: number;
  /** How many delays were measured, and the longest of them, at most `LOOP_WORST`. */
  count: number;
  worst: readonly number[];
}
/** Of ten seconds with 50 delays each, the 99th percentile is the sixth longest. */
export const LOOP_WORST = 6;

/** What only the process can measure. A Core without it takes no samples and times nothing. */
export interface PerfProbe {
  /** Milliseconds with their fraction, since a start that means nothing. */
  elapsed(): number;
  /** How late the event loop was since the last call. */
  loop(): LoopDelay;
  usage(): { cpuMicros: number; rssBytes: number; heapUsedBytes: number };
  /** `KODA_PERF_STRICT=1`: what goes over a budget of a guard throws (L27 §5.3). */
  strict: boolean;
}

export interface PerfMonitor {
  /** For the one writer connection. */
  observer: DbObserver;
  /** One finished call that waited for nobody. */
  call(procedure: string, ms: number): void;
  mark(mark: PerfMark): void;
  samples(): PerfSample[];
  slow(): SlowOperation[];
  marks(): PerfMark[];
  /** Tells every sample from now on. */
  onSample(listener: (sample: PerfSample) => void): () => void;
  start(): void;
  stop(): void;
}
