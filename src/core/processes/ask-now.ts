import { execFileSync } from 'node:child_process';

/**
 * One short question to a program of the system, answered before the caller goes on. For checks that
 * must stand between two steps of the same code, such as the one of a key file (L03 §5.1.1). It
 * stops the whole Core meanwhile, so nothing that a run needs often may use it.
 */
export function askNow(
  command: string,
  args: readonly string[],
  { env, timeoutMs }: { env: Record<string, string>; timeoutMs: number },
): string {
  return execFileSync(command, [...args], {
    ...{ env, timeout: timeoutMs, windowsHide: true, encoding: 'utf8' },
    stdio: ['ignore', 'pipe', 'ignore'],
  });
}
