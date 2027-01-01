import type { WriteTx } from '../db';
import { KodaError } from '../kernel';
import type { ProbeResult, ProbeRunner } from '../processes';
import type { CoveredRowChange, CoveredWriter, SandboxBackend, SandboxFsConfig } from './ports';

/** Test stand-ins for the ports the sandbox consumes. Not exported from `index.ts`. */

/**
 * Answers each probed binary from a table; a missing entry is `notFound`. A key
 * `<command> -- <program …>` answers only the calls that run that program (after `--`), before
 * the plain `<command>` key.
 */
export function fakeProbe(answers: Record<string, Partial<ProbeResult>>): ProbeRunner & {
  calls: string[];
} {
  const calls: string[] = [];
  return {
    calls,
    run(command, args) {
      calls.push(command);
      const dashes = args.indexOf('--');
      const program = dashes >= 0 ? `${command} -- ${args.slice(dashes + 1).join(' ')}` : null;
      const answer = (program !== null ? answers[program] : undefined) ?? answers[command];
      return Promise.resolve(
        answer
          ? { exitCode: 0, stdout: '', stderr: '', notFound: false, ...answer }
          : { exitCode: null, stdout: '', stderr: '', notFound: true },
      );
    },
  };
}

/** Records wraps; `fail` makes the next wraps throw like a library error would. */
export function fakeBackend(): SandboxBackend & {
  wraps: { commandLine: string; config: SandboxFsConfig }[];
  ports: number[];
  ripgrep: (string | null | undefined)[];
  bwrap: (string | null | undefined)[];
  released: number;
  fail: boolean;
} {
  const state = {
    wraps: [] as { commandLine: string; config: SandboxFsConfig }[],
    ports: [] as number[],
    ripgrep: [] as (string | null | undefined)[],
    bwrap: [] as (string | null | undefined)[],
    released: 0,
    fail: false,
    initialize(port: number, ripgrepCommand?: string | null, bwrap?: string | null) {
      state.ports.push(port);
      state.ripgrep.push(ripgrepCommand);
      state.bwrap.push(bwrap);
      return Promise.resolve();
    },
    wrap(input: { commandLine: string; cwd: string; config: SandboxFsConfig }) {
      if (state.fail) return Promise.reject(new Error('bwrap went away'));
      state.wraps.push({ commandLine: input.commandLine, config: input.config });
      return Promise.resolve(`confined ${input.commandLine}`);
    },
    release() {
      state.released += 1;
    },
    reset: () => Promise.resolve(),
  };
  return state;
}

/**
 * M's covered writer: `widen` fails `vault.locked` while `locked`, `narrow` always applies. Both
 * record the change they were given (the signed values).
 */
export function fakeCovered(db: { write<T>(fn: (tx: WriteTx) => T): T }): CoveredWriter & {
  locked: boolean;
  widened: CoveredRowChange[];
  narrowed: CoveredRowChange[];
} {
  const state = {
    locked: false,
    widened: [] as CoveredRowChange[],
    narrowed: [] as CoveredRowChange[],
    widen(change: CoveredRowChange, apply: (tx: WriteTx) => void) {
      if (state.locked) return Promise.reject(new KodaError('vault.locked'));
      state.widened.push(change);
      db.write(apply);
      return Promise.resolve();
    },
    narrow(change: CoveredRowChange, apply: (tx: WriteTx) => void) {
      state.narrowed.push(change);
      db.write(apply);
      return Promise.resolve();
    },
  };
  return state;
}
