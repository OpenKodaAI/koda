import { execFile } from 'node:child_process';
import type { ProbeRunner } from './ports';

/** What a program needs besides `PATH` and `LC_ALL`, for one whose behaviour hangs on it. */
export interface ProbeEnvironment {
  /** Names that are copied from `source` when they are there. */
  keep?: readonly string[];
  set?: Readonly<Record<string, string>>;
}

/**
 * Short diagnostic commands (the sandbox's start-up probe, L09 §5.10): no `processes` row, an
 * environment of `PATH` and `LC_ALL` only, a hard timeout and capped output. Not for agent work:
 * that goes through `ProcessSpawner`.
 */
export function createProbeRunner(
  source: Readonly<Record<string, string | undefined>>,
  { keep = [], set = {} }: ProbeEnvironment = {},
): ProbeRunner {
  const env: Record<string, string> = { LC_ALL: 'C' };
  for (const name of ['PATH', ...keep]) {
    const value = source[name];
    if (value) env[name] = value;
  }
  Object.assign(env, set);
  return {
    run(command, args, timeoutMs, maxBytes = 64 * 1024, enough) {
      return new Promise((resolve) => {
        let ended = false;
        const child = execFile(
          command,
          [...args],
          {
            env,
            timeout: timeoutMs,
            maxBuffer: maxBytes,
            windowsHide: true,
            encoding: 'utf8',
            // One that does not listen to SIGTERM would keep whoever waits here for ever.
            killSignal: 'SIGKILL',
          },
          (error, stdout, stderr) => {
            const code = (error as NodeJS.ErrnoException | null)?.code;
            const notFound = code === 'ENOENT' || code === 'EACCES';
            const exitCode =
              error === null
                ? 0
                : typeof error.code === 'number'
                  ? error.code
                  : notFound
                    ? null
                    : 1;
            // Node also ends one that said too much, and names that.
            const timedOut = error?.killed === true && !ended && typeof code !== 'string';
            resolve({ exitCode, stdout, stderr, notFound, ...(timedOut ? { timedOut } : {}) });
          },
        );
        if (!enough) return;
        let said = '';
        child.stdout?.on('data', (text: string) => {
          said += text;
          if (ended || !enough(said)) return;
          ended = true;
          child.kill('SIGKILL');
        });
      });
    },
  };
}
