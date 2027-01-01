import type { ProcessOwner } from '@koda/contracts/entities/session';

/** Ports of the process sampler (L22 §5.3). */

export interface ProcessSample {
  pid: number;
  parentPid: number;
  /** Resident memory. The working set on Windows. */
  bytes: number;
  /** Processor time used since the process started, in ms. Null: the system did not say. */
  cpuMs: number | null;
  /** Of the executable, without a path and never with an argument. */
  name: string;
}

export interface ProcessProbe {
  /** Starts what the passes need. The time this takes is not the time of a pass. */
  open(signal: AbortSignal): Promise<void>;
  /**
   * One pass over the process table: `roots` with their descendants, at most 2,000. A `KodaError`
   * when the table could not be read in time.
   */
  tree(roots: readonly number[], signal: AbortSignal): Promise<readonly ProcessSample[]>;
  /** Ends what `open` started. The next `open` starts it again. */
  close(): void;
}

/** The children that Koda started and that still run (L06 §2.6). */
export interface ProcessOwners {
  running(): readonly { pid: number; owner: ProcessOwner }[];
}
