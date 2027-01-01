import { rm } from 'node:fs/promises';
import * as z from 'zod';
import { readPlain, writePrivate } from './files';

const RUNS_MAX = 10;
const CORES_MAX = 50;
const SEEN_MAX = 500;
/** L29 §5.9.2: at most so many reports an hour. */
export const SENDS_PER_HOUR = 10;

const Run = z.strictObject({
  at: z.number(),
  version: z.string(),
  electron: z.string().optional(),
  node: z.string(),
  channel: z.string(),
  track: z.string(),
  contractVersion: z.string(),
  schemaVersion: z.string().nullable(),
  /** The Cores of this run. A dump has the number of its process and not its name. */
  cores: z.array(z.strictObject({ pid: z.number(), safeMode: z.boolean() })).max(CORES_MAX),
});
export type CrashRun = z.infer<typeof Run>;

/**
 * `crash/state.json`: what main has to know after a crash. It exists only while the person lets
 * reports go. A crash from before is not theirs to send, so `since` says when they said yes.
 */
const State = z.strictObject({
  since: z.number(),
  runs: z.array(Run).max(RUNS_MAX),
  /** The names of the dumps that were read. */
  seen: z.array(z.string().max(200)).max(SEEN_MAX),
  /** The times of the last sends. */
  sends: z.array(z.number()).max(SENDS_PER_HOUR),
  lastSentAt: z.number().optional(),
  lastError: z.strictObject({ status: z.int().min(100).max(599).nullable() }).optional(),
});
export type CrashState = z.infer<typeof State>;

export const freshState = (now: number): CrashState => ({
  ...{ since: now, runs: [], seen: [], sends: [] },
});

export function createStateFile(file: string) {
  return {
    async load(): Promise<CrashState | undefined> {
      const text = (await readPlain(file, 1_048_576))?.toString('utf8');
      try {
        return text === undefined ? undefined : State.parse(JSON.parse(text));
      } catch {
        return undefined;
      }
    },
    save: (state: CrashState) =>
      writePrivate(
        file,
        JSON.stringify({
          ...state,
          runs: state.runs.slice(-RUNS_MAX),
          seen: state.seen.slice(-SEEN_MAX),
          sends: state.sends.slice(-SENDS_PER_HOUR),
        }),
      ),
    remove: () => rm(file, { force: true }),
  };
}
export type StateFile = ReturnType<typeof createStateFile>;
