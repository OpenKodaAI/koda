import { KodaError } from '../../kernel';
import type { HostBoxes } from '../ports';
import { changedFiles, filesOf, lookOf, noteFiles, type Look } from './changes';

/** A command that changes more than an answer of this size holds is not followed. */
const ANSWER_BYTES = 8 * 1024 * 1024;
const LOOK_MS = 120_000;

/**
 * A Windows host has no sandbox (L09 §5.10), so nothing here confines a command. What a command
 * changed is found by looking at the files before it and after it.
 */
export function createWindowsBoxes(deps: {
  /** The folder of the running commands. */
  run: string;
  words(
    make: (mark: string) => string,
    use: { timeoutMs: number; maxBytes: number; signal?: AbortSignal },
  ): Promise<string[]>;
}): HostBoxes & {
  /** Looks at the files, when this is a command that somebody asks about later. */
  before(id: string, signal?: AbortSignal): Promise<void>;
} {
  const looks = new Map<string, Look>();
  const use = (signal?: AbortSignal) => ({
    ...{ timeoutMs: LOOK_MS, maxBytes: ANSWER_BYTES },
    ...(signal ? { signal } : {}),
  });
  const unavailable = () =>
    Promise.reject(
      new KodaError('guardrail.denied', { params: { reason: 'sandbox_unavailable' } }),
    );
  return {
    noted(id, command, { roots, quiet = [] }) {
      looks.set(id, lookOf(roots, quiet));
      return command;
    },
    async before(id, signal) {
      const look = looks.get(id);
      if (!look) return;
      looks.delete(id);
      // Without a note the command still runs. `changed` then says that nobody knows.
      await deps.words((mark) => noteFiles(mark, deps.run, id, look), use(signal));
    },
    confined: unavailable,
    relay: () => Promise.resolve(false),
    door: unavailable,
    said: () => Promise.resolve({ refused: false, failed: false, blocked: false }),
    // Without a sandbox nothing puts a link back, so no command left a note.
    leads: (paths) => Promise.resolve(paths.map(() => [])),
    changed: async (id, signal) =>
      filesOf(await deps.words((mark) => changedFiles(mark, deps.run, id), use(signal))),
  };
}
