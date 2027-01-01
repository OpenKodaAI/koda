import type { HostCapabilities } from '@koda/contracts/entities/host-capabilities';
import { windowsRoom, type HostDriver } from '../../hosts';
import { KodaError, quoted } from '../../kernel';
import type { ToolScope } from '../../tools';

/** What differs between the systems that a host may have (L24b §5.30). */

export interface HostPlace {
  os: 'linux' | 'darwin' | 'win32';
  home: string;
  config?: string | undefined;
  data?: string | undefined;
}

export const osOf = (caps: Pick<HostCapabilities, 'platform' | 'os'>): HostPlace['os'] =>
  caps.platform === 'windows' ? 'win32' : caps.os.startsWith('Darwin') ? 'darwin' : 'linux';

/** Where a host keeps temporary files: the one folder of every POSIX system, or the user's own. */
export const tempOf = ({ os, home, data }: HostPlace): string =>
  os === 'win32' ? `${data ?? `${home}\\AppData\\Local`}\\Temp` : '/tmp';

/** The variables by which a program finds the folder for its temporary files. */
export const tempVariables = (os: HostPlace['os'], folder: string): Record<string, string> =>
  os === 'win32' ? { TEMP: folder, TMP: folder } : { TMPDIR: folder };

/** The names by which the denylist knows a folder that the user moved (L09 §5.9). */
export const movedFolders = ({ os, config, data }: HostPlace) =>
  os === 'win32'
    ? { APPDATA: config, LOCALAPPDATA: data }
    : { XDG_CONFIG_HOME: config, XDG_DATA_HOME: data };

/** `bash -c` as on this computer, or `sh -c` where the host has no bash (L08 §5.10). */
const POSIX_SHELL: NonNullable<ToolScope['shell']> = {
  platform: 'posix',
  argv: (command) => [
    '/bin/sh',
    '-c',
    'exec "$(command -v bash || echo /bin/sh)" -c "$1"',
    'sh',
    command,
  ],
};
/** Every Windows has this one, and the driver of the host needs it too. */
const WINDOWS_SHELL: NonNullable<ToolScope['shell']> = {
  platform: 'win32',
  argv: (command) => ['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', command],
};
export const shellOf = (driver: Pick<HostDriver, 'os'>): NonNullable<ToolScope['shell']> =>
  driver.os === 'windows' ? WINDOWS_SHELL : POSIX_SHELL;

const SCRIPT_MS = 20_000;

/** Makes the folder of an agent, and the one for the temporary files of a run. */
export async function makeRoom(
  driver: HostDriver,
  { outputDir, tempDir }: { outputDir: string | null; tempDir: string | null },
  signal: AbortSignal,
): Promise<void> {
  const text =
    driver.os === 'windows'
      ? windowsRoom(outputDir, tempDir)
      : `umask 077
${outputDir === null ? '' : `mkdir -p -- ${quoted(outputDir)} || exit 1`}
${tempDir === null ? 'exit 0' : `t=${quoted(tempDir)}`}
mkdir -- "$t" 2> /dev/null || { [ -d "$t" ] && [ ! -h "$t" ] && chmod 700 "$t"; } || exit 1
`;
  const { code } = await driver.script(text, { timeoutMs: SCRIPT_MS, signal });
  if (code !== 0) throw new KodaError('host.path_denied', { detail: outputDir ?? tempDir ?? '' });
}
