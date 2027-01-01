import { KodaError, type Clock } from '../../kernel';
import {
  policyOf,
  POSIX_COMMAND,
  runScript,
  WINDOWS_COMMAND,
  windowsLine,
  type Exec,
  type ScriptResult,
} from '../script';

/** Which of the two drivers fits a host (L24b §5.29). One round trip at each connection. */

const TIMEOUT_MS = 10_000;
/** The first PowerShell of a Windows computer starts slowly. */
const WINDOWS_MS = 30_000;
const MARK = 'koda-ok';
const POSIX_SCRIPT = `printf '${MARK} posix %s\\n' "$(uname -s)"\n`;
const WINDOWS_SCRIPT = `'${MARK} windows ' + [Environment]::OSVersion.Version`;

export interface Platform {
  platform: 'posix' | 'windows';
  /** What the host calls its system, such as `Linux` or `10.0.20348.0`. */
  system: string;
}

/** A login file may print before the answer, so the answer is a line of its own. */
function answer({ stdout }: ScriptResult, platform: Platform['platform']): Platform | undefined {
  const line = stdout.split(/\r?\n/).find((text) => text.startsWith(`${MARK} ${platform}`));
  if (line === undefined) return undefined;
  const system = line.slice(MARK.length + platform.length + 2).trim();
  return { platform, system: system.slice(0, 64) || 'unknown' };
}

const firstLine = (results: readonly ScriptResult[]) => {
  const lines = results.flatMap(({ stdout, stderr }) => `${stdout}\n${stderr}`.split(/\r?\n/));
  // Text of the host: without control characters, and never more than a line.
  const line = lines.find((text) => text.trim() !== '') ?? '';
  return line.replace(/[^\P{C}]/gu, '').slice(0, 200);
};

/** `host.unsupported_platform` with what the host said, so that a person sees what it is. */
export async function detectPlatform(
  host: { exec: Exec; server: string },
  clock: Clock,
  signal?: AbortSignal,
): Promise<Platform> {
  const run = (command: string, input: string, timeoutMs: number) =>
    runScript(host.exec, command, input, { timeoutMs, signal }, clock);
  const tried: ScriptResult[] = [];
  const windowsServer = /OpenSSH_for_Windows/i.test(host.server);
  // No POSIX command ever goes to a server that says it runs on Windows.
  if (!windowsServer) {
    const posix = await run(POSIX_COMMAND, POSIX_SCRIPT, TIMEOUT_MS);
    const found = answer(posix, 'posix');
    if (found) return found;
    tried.push(posix);
  }
  const windows = await run(WINDOWS_COMMAND, windowsLine(WINDOWS_SCRIPT), WINDOWS_MS);
  const found = answer(windows, 'windows');
  if (found) return found;
  tried.push(windows);
  const policy = windowsServer ? policyOf(windows.stderr) : undefined;
  if (policy) throw new KodaError('host.windows_policy', { params: { policy } });
  throw new KodaError('host.unsupported_platform', {
    params: { banner: host.server, line: firstLine(tried) },
  });
}
