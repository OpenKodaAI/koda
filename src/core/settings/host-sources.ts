import { execFile } from 'node:child_process';
import type { GitConfig, OsUser } from './ports';

/**
 * Production sources of the first-boot profile (L26 §5.3). Child processes get an allow-listed
 * environment (AGENTS.md rule 6): `PATH` to find the binary, the user's home and nothing else.
 */

const RUN_TIMEOUT_MS = 5_000;
const GIT_HARDENING = ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null'] as const;
const MAX_OUTPUT = 64 * 1024;

/** Runs `file args`; the trimmed stdout, or `null` on any failure or empty output. */
function run(file: string, args: string[], env: NodeJS.ProcessEnv): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      { env, timeout: RUN_TIMEOUT_MS, maxBuffer: MAX_OUTPUT, windowsHide: true, encoding: 'utf8' },
      (error, stdout) => {
        const text = error ? '' : stdout.trim();
        resolve(text === '' ? null : text);
      },
    );
  });
}

function childEnv(homeDir: string, platform: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { HOME: homeDir, GIT_CONFIG_NOSYSTEM: '1', LANG: 'C.UTF-8' };
  const path = process.env['PATH'] ?? process.env['Path'];
  if (path !== undefined) env['PATH'] = path;
  if (platform === 'win32') {
    env['USERPROFILE'] = homeDir;
    const systemRoot = process.env['SystemRoot'];
    if (systemRoot !== undefined) env['SystemRoot'] = systemRoot;
  }
  return env;
}

/**
 * `git config --global user.name` / `user.email`, read with `HOME` set to the OS account's home
 * (so a test can point it at a temp home). A missing `git` or an unset value is `null`.
 */
export function createGitConfig(deps: { osUser: OsUser; platform: string }): GitConfig {
  return {
    async globalUser() {
      const { homeDir } = await deps.osUser.info();
      const env = childEnv(homeDir, deps.platform);
      // Hardened like every Koda git call (L08 §5.12; adv-m3 guardrails #6): a repository's own
      // fsmonitor or hooks never run, wherever the Core's working directory is.
      const read = (key: string) =>
        run('git', [...GIT_HARDENING, 'config', '--global', '--get', key], env);
      const [name, email] = await Promise.all([read('user.name'), read('user.email')]);
      return { name, email };
    },
  };
}

/** The GECOS field's first part (`Ada Lovelace,Room 1,…` → `Ada Lovelace`). */
function gecosName(passwdLine: string): string | null {
  const gecos = passwdLine.split(':')[4] ?? '';
  const name = gecos.split(',')[0]?.trim() ?? '';
  return name === '' ? null : name;
}

/** The platform full-name lookup (§5.3): `id -F` on macOS, `getent passwd` on Linux. */
async function fullNameOf(username: string, homeDir: string, platform: string) {
  const env = childEnv(homeDir, platform);
  if (platform === 'darwin') return run('id', ['-F', username], env);
  if (platform === 'linux') {
    const line = await run('getent', ['passwd', username], env);
    return line === null ? null : gecosName(line);
  }
  // Windows: no lookup without a shell or a native module; the account name is used (§5.3).
  return null;
}

/** `osUser` with its `fullName` filled by the platform lookup when the host did not know it. */
export function withFullName(osUser: OsUser, platform: string): OsUser {
  return {
    async info() {
      const info = await osUser.info();
      if (info.fullName !== null) return info;
      const fullName = await fullNameOf(info.username, info.homeDir, platform);
      return { ...info, fullName };
    },
  };
}
