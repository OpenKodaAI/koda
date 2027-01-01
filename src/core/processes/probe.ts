import { execFile } from 'node:child_process';
import type { ProbeRunner } from './ports';

/**
 * Short diagnostic commands (the sandbox's start-up probe, L09 §5.10): no `processes` row, an
 * environment of `PATH` and `LC_ALL` only, a hard timeout and capped output. Not for agent work:
 * that goes through `ProcessSpawner`.
 */
export function createProbeRunner(
  source: Readonly<Record<string, string | undefined>>,
): ProbeRunner {
  const env: Record<string, string> = { LC_ALL: 'C' };
  if (source['PATH']) env['PATH'] = source['PATH'];
  return {
    run(command, args, timeoutMs, maxBytes = 64 * 1024) {
      return new Promise((resolve) => {
        execFile(
          command,
          [...args],
          { env, timeout: timeoutMs, maxBuffer: maxBytes, windowsHide: true, encoding: 'utf8' },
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
            resolve({ exitCode, stdout, stderr, notFound });
          },
        );
      });
    },
  };
}
