import { BASE_ENV, PLATFORM_ENV, selectBaseEnvironment } from '@koda/contracts/security/child-env';
import { KodaError } from '../kernel';
import type { SecretRedactor } from './ports';

import {
  CONSUMER_ENV,
  isNeverPassed,
  isListedEnvName,
  windowsHomeNames,
} from '@koda/contracts/security/consumer-env';
export { BASE_ENV, PLATFORM_ENV, CONSUMER_ENV, isNeverPassed, isListedEnvName };

export type EnvConsumer = keyof typeof CONSUMER_ENV;

/** The secret-name pattern of §5.3, refused for user-declared shell variables (`env.secret_name`). */
export const SECRET_ENV_NAME = /(TOKEN|KEY|SECRET|PASS|PASSWORD|AUTH|CREDENTIAL|COOKIE)/i;

/** The author of a commit, and what Koda sets for the shell itself. */
const HARMLESS_GIT = /^GIT_((AUTHOR|COMMITTER)_(NAME|EMAIL|DATE)|PAGER|TERMINAL_PROMPT)$/;

/**
 * Names that change which program runs, or what a shell or Git runs before the command (R4971). A
 * command can still set one in its own line, where the guardrails and the person read it.
 */
export function changesPrograms(name: string): boolean {
  // Windows does not tell the case of a name.
  const upper = name.toUpperCase();
  if (upper.startsWith('GIT_')) return !HARMLESS_GIT.test(upper);
  return /^(PATH|PATHEXT|COMSPEC|LD_.*|DYLD_.*|NODE_OPTIONS|NODE_PATH|KODA_.*|ELECTRON_.*|BASH_ENV|ENV|BASH_FUNC_.*|BASHOPTS|SHELLOPTS|PROMPT_COMMAND|IFS|ZDOTDIR)$/.test(
    upper,
  );
}

const PROXY_NAMES = new Set(['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy']);

/** A proxy URL without `user:password@`; the removed part is returned for the redactor. */
export function stripProxyUserinfo(value: string): { value: string; userinfo: string | null } {
  const endpoint = value.trim();
  // A literal @ inside the password is accepted by URL parsers. Only the last one
  // delimits the host. Proxy tools also accept authorities without a scheme.
  const at = endpoint.lastIndexOf('@');
  if (at < 0) return { value: endpoint, userinfo: null };
  const scheme = /^(?:[a-z][a-z0-9+.-]*:)?\/\//i.exec(endpoint)?.[0] ?? '';
  return { value: scheme + endpoint.slice(at + 1), userinfo: endpoint.slice(scheme.length, at) };
}

export interface ChildEnvOptions {
  consumer: EnvConsumer;
  /** The Core's own environment (`process.env`). */
  source: Readonly<Record<string, string | undefined>>;
  platform: string;
  /** Values of the consumer row (`TMPDIR` = the run temp dir, `KODA_RUN`, …). */
  set?: Readonly<Record<string, string>>;
  /** Plain variables the user declared (agent shell: L10; SSH host vars: L24b). */
  userVars?: Readonly<Record<string, string>>;
  /** Variables an MCP server config declares (values already dereferenced). */
  serverEnv?: Readonly<Record<string, string>>;
  redactor?: SecretRedactor;
}

export function inheritedEnvironment({
  source,
  platform,
  redactor,
}: Pick<ChildEnvOptions, 'source' | 'platform' | 'redactor'>) {
  const env = selectBaseEnvironment(source, platform);
  for (const name of PROXY_NAMES) {
    const proxy = env[name];
    if (proxy === undefined) continue;
    const stripped = stripProxyUserinfo(proxy);
    if (stripped.userinfo) {
      const parts = stripped.userinfo.split(':').filter((part) => part.length > 0);
      redactor?.prime(`env:proxy:${name}`, [stripped.userinfo, ...parts], 'proxy');
    }
    env[name] = stripped.value;
  }
  return env;
}

/** Builds a child environment from nothing (§5.5). */
export function buildChildEnv(options: ChildEnvOptions): Record<string, string> {
  const env = inheritedEnvironment(options);
  const allowed = CONSUMER_ENV[options.consumer] as readonly string[];
  for (const [name, value] of Object.entries(options.set ?? {})) {
    if (
      !allowed.includes(name) ||
      isNeverPassed(name) ||
      (options.platform !== 'win32' && windowsHomeNames.includes(name))
    ) {
      throw new KodaError('core.internal', {
        detail: `env ${name} not in the ${options.consumer} row`,
      });
    }
    env[name] = value;
  }
  const refused = (name: string) =>
    isNeverPassed(name) || (options.consumer === 'agent-shell' && changesPrograms(name));
  const fixed = new Set(Object.keys(options.set ?? {}));
  for (const [name, value] of Object.entries(options.userVars ?? {})) {
    if (SECRET_ENV_NAME.test(name)) throw new KodaError('env.secret_name', { params: { name } });
    // What Koda sets for the consumer (`TMPDIR` = the run temp dir, `KODA_RUN`, `PAGER=cat`)
    // is never replaced by a user or model variable (adv-m3 guardrails #3).
    if (!refused(name) && !fixed.has(name)) env[name] = value;
  }
  for (const [name, value] of Object.entries(options.serverEnv ?? {})) {
    if (!refused(name)) env[name] = value;
  }
  return env;
}

/**
 * The `-c` options every Koda-initiated git call passes before its subcommand (L08 §5.12; adv-m3
 * guardrails #6): a repository's own fsmonitor command and hooks never run, so config a confined
 * command planted is inert for Koda's own git.
 */
export const GIT_HARDENING_ARGS = [
  '-c',
  'core.fsmonitor=false',
  '-c',
  'core.hooksPath=/dev/null',
] as const;

/** The constant part of every Koda-initiated git call (§5.5 git row; L08 §5.12 owns the `-c`s). */
export function gitEnv(sshRemote: boolean): Record<string, string> {
  return {
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_PAGER: 'cat',
    GIT_EDITOR: ':',
    GIT_ASKPASS: '',
    SSH_ASKPASS: '',
    GIT_PROXY_COMMAND: '',
    ...(sshRemote ? { GIT_SSH_COMMAND: 'ssh -o BatchMode=yes' } : {}),
  };
}
