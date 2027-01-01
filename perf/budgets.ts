/**
 * The budgets of L27 §5.2. One budget can have several parts, and each part has a row of its own in
 * the result of a run. A limit here is the text of the document and never changes to pass a run.
 */

export type BudgetKind = 'counter' | 'timing' | 'memory';
export type Unit = 'ms' | 'count' | 'bytes' | 'MB' | '%' | 'fps';

/** The job that measures a budget. A run of one job is complete when it has every id of the job. */
export const JOBS = ['core', 'electron', 'pwa', 'ssh', 'soak', 'release'] as const;
export type Job = (typeof JOBS)[number];

export interface Part {
  /** `B8.pages`: the budget and the part. */
  id: string;
  what: string;
  kind: BudgetKind;
  unit: Unit;
  /** The measured value has to be at most this, or at least this with `atLeast`. */
  limit: number;
  atLeast?: true;
  job: Job;
}

const part = (
  id: string,
  job: Job,
  kind: BudgetKind,
  limit: number,
  unit: Unit,
  what: string,
): Part => ({ id, job, kind, limit, unit, what });

export const BUDGETS: readonly Part[] = [
  part('B1.p50', 'electron', 'timing', 1_500, 'ms', 'Cold start to interactive, median'),
  part('B1.p95', 'electron', 'timing', 2_500, 'ms', 'Cold start to interactive, p95'),
  part('B2.p50', 'electron', 'timing', 800, 'ms', 'Warm start to interactive, median'),
  part('B3.ready', 'core', 'timing', 400, 'ms', 'Core ready after its process started, p95'),
  part('B4.wrong', 'electron', 'counter', 0, 'count', 'First frames with the wrong theme'),
  part('B5.cached', 'electron', 'timing', 100, 'ms', 'Route with cached data to content, p95'),
  part('B5.skeleton', 'electron', 'timing', 300, 'ms', 'Route without data to skeleton, p95'),
  part('B5.content', 'electron', 'timing', 800, 'ms', 'Route without data to content, p95'),
  part('B6.long', 'electron', 'counter', 0, 'count', 'Long tasks over 50 ms under W-stream'),
  part('B6.frame', 'electron', 'timing', 20, 'ms', 'Frame under W-stream, p95'),
  { ...part('B6.fps', 'electron', 'timing', 58, 'fps', 'Frames under W-stream'), atLeast: true },
  part('B7.paint', 'electron', 'timing', 50, 'ms', 'Token to screen, p95'),
  part('B8.pages', 'electron', 'counter', 1, 'count', 'Pages of messages before the paint'),
  part('B8.paint', 'electron', 'timing', 300, 'ms', 'Open the long conversation, p95'),
  part('B9.nodes', 'electron', 'counter', 3_000, 'count', 'Most nodes of the transcript'),
  part('B9.frame', 'electron', 'timing', 20, 'ms', 'Frame of a fling, p95'),
  part('B10.memory', 'electron', 'memory', 150, 'MB', 'Window with the long conversation'),
  part('B11.core', 'electron', 'timing', 0.5, '%', 'Idle and visible: Core'),
  part('B11.main', 'electron', 'timing', 0.2, '%', 'Idle and visible: main'),
  part('B11.renderer', 'electron', 'timing', 2, '%', 'Idle and visible: window'),
  part('B11.still', 'electron', 'timing', 0.5, '%', 'Idle, mascots still: window'),
  part('B12.timers', 'electron', 'counter', 0, 'count', 'Timers of a hidden window in 60 s'),
  part('B12.frames', 'electron', 'counter', 0, 'count', 'Frames of a hidden window in 60 s'),
  part('B12.core', 'electron', 'timing', 0.5, '%', 'Hidden: Core'),
  part('B13.total', 'electron', 'memory', 450, 'MB', 'Counted processes after the start'),
  part('B13.heap', 'electron', 'memory', 150, 'MB', 'Heap of the Core after the start'),
  part('B14.p99', 'electron', 'timing', 20, 'ms', 'Event loop of the Core under load, p99'),
  part('B14.max', 'electron', 'timing', 50, 'ms', 'Event loop of the Core under load, longest'),
  part('B15.p99', 'core', 'timing', 4, 'ms', 'Statement on the Core thread, p99'),
  part('B15.max', 'core', 'timing', 16, 'ms', 'Statement on the Core thread, longest'),
  part('B15.write', 'core', 'timing', 4, 'ms', 'Write transaction, p95'),
  part('B16.paint', 'electron', 'timing', 100, 'ms', 'Quick search, key to results, p95'),
  part('B17.query', 'core', 'timing', 500, 'ms', 'Report of 90 days, p95'),
  part('B17.core', 'core', 'counter', 0, 'count', 'Statements of a report on the Core thread'),
  part('B17.paint', 'electron', 'timing', 800, 'ms', 'Reports page to the chart, p95'),
  part('B18.p50', 'core', 'timing', 2, 'ms', 'Round trip of a small query, median'),
  part('B18.p95', 'core', 'timing', 5, 'ms', 'Round trip of a small query, p95'),
  part('B19.entry', 'electron', 'counter', 600 * 1024, 'bytes', 'Entry chunk, gzip'),
  part('B19.route', 'electron', 'counter', 250 * 1024, 'bytes', 'Largest route chunk, gzip'),
  part('B20.shell', 'pwa', 'timing', 1_000, 'ms', 'Warm phone to its shell'),
  part('B20.inbox', 'pwa', 'timing', 2_000, 'ms', 'Warm phone to live data'),
  part('B21.ticks', 'electron', 'counter', 1, 'count', 'Updates of the status bar in a second'),
  part('B21.script', 'electron', 'timing', 1, 'ms', 'Scripting of one update, p95'),
  part('B22.replay', 'core', 'timing', 3_000, 'ms', 'Replay of the long conversation'),
  part('B23.quit', 'electron', 'timing', 1_500, 'ms', 'Quit to the end of the process'),
  part('B24.lost', 'core', 'counter', 0, 'count', 'Lost bytes of a terminal'),
  part('B24.parses', 'core', 'counter', 0, 'count', 'Terminal parse calls on the Core thread'),
  part('B24.p99', 'core', 'timing', 20, 'ms', 'Event loop during a terminal stream, p99'),
  part('B25.checkpoint', 'core', 'timing', 2_000, 'ms', 'Checkpoint of W-repo, p95'),
  {
    ...part('B25.skipped', 'core', 'counter', 3, 'count', 'Large files listed as skipped'),
    atLeast: true,
  },
  part('B26.connect', 'ssh', 'timing', 1_500, 'ms', 'SSH connection and sign-in, p95'),
  part('B26.exec', 'ssh', 'timing', 100, 'ms', 'SSH command, p95'),
  part('B26.read', 'ssh', 'timing', 300, 'ms', 'SFTP read of 1 MiB, p95'),
  part('B27.core', 'soak', 'memory', 20, 'MB', 'Heap growth of the Core in a day'),
  part('B27.renderer', 'soak', 'memory', 20, 'MB', 'Heap growth of the window in a day'),
  part('B28.durable', 'core', 'timing', 30, 'ms', 'Durable write, p95'),
  part('B29.capture', 'release', 'timing', 150, 'ms', 'Capture, scale and encode, p95'),
];

/** The jobs of one ordinary run (L27 §10 AC 1). The four others write their own ids. */
export const RUN_JOBS: readonly Job[] = ['core', 'electron'];

export const partOf = (id: string): Part | undefined => BUDGETS.find((one) => one.id === id);
