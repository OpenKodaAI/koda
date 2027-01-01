import { lstat, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, posix, relative } from 'node:path';
import { fixed } from './git/fixed';
import { isId } from '@koda/contracts/ids';
import { bareHost, classifyAddress } from '@koda/contracts/security/ip';
import { KodaError } from '../kernel';
import { buildChildEnv, gitEnv, GIT_HARDENING_ARGS } from '../secrets';
import type { GitAuthorization, KnowledgeGitDeps } from './ports';

export const invalid = () => new KodaError('knowledge.repo_invalid');
export const unavailable = () => new KodaError('knowledge.source_unavailable');
const scheme = () => new KodaError('knowledge.repo_scheme');
const invalidAccount = () => new KodaError('integrations.account_expired');

function unsafePart(part: string) {
  return !part || part.startsWith('.') || part.endsWith('.lock');
}

/** git check-ref-format --allow-onelevel plus L20's option guard. */
export function validateRef(ref: string) {
  if (
    ref.startsWith('-') ||
    ref.endsWith('.') ||
    ref === '@' ||
    ref.includes('..') ||
    ref.includes('@{') ||
    /[\p{Cc} ~^:?*[\\]/u.test(ref) ||
    ref.split('/').some(unsafePart)
  )
    throw new KodaError('git.invalid_ref');
}

function validHost(hostname: string) {
  const name = bareHost(hostname);
  if (classifyAddress(name)) return true;
  return (
    name.length <= 253 &&
    name.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
  );
}

export function httpsRepository(raw: string) {
  if (!/^https:\/\/[^/@?#]+\//i.test(raw) || /[\p{Cc}\\?#\s]/u.test(raw) || !URL.canParse(raw))
    throw scheme();
  const url = new URL(raw);
  if (!validHost(url.hostname) || url.port === '0' || url.username || url.password) throw scheme();
  // Inspect the unnormalized input too. URL parsing folds escaped dot components.
  const path = raw.slice(raw.indexOf('/', 8) + 1);
  let parts: string[];
  try {
    parts = path.split('/').map(decodeURIComponent);
  } catch {
    throw scheme();
  }
  if (
    !parts[0] ||
    parts[0].startsWith('-') ||
    parts.some((part) => part === '.' || part === '..' || /[\p{Cc}\\/:]/u.test(part))
  )
    throw scheme();
  return url;
}

async function credential(accountId: string | undefined, grant: GitAuthorization, onHost: boolean) {
  const helper = grant.credential;
  if (!helper && accountId === undefined) return [];
  if (!isId('acc', accountId) || !helper || accountId !== helper.accountId) throw invalidAccount();
  if (helper.inline) {
    // A line for the shell of Git. The Core wrote it, and only for a host.
    if (!onHost || !/^!f\(\)\{[^\r\n\0]+$/.test(helper.inline.helper)) throw invalidAccount();
    return ['credential.useHttpPath=true', 'credential.helper=' + helper.inline.helper];
  }
  const path = helper.helperPath;
  // Git interprets helpers as command lines. Only a verified, absolute Core executable
  // can cross this boundary. Its account channel remains private to the grant.
  const absolute = onHost ? posix.isAbsolute(path) : isAbsolute(path);
  if (!absolute || /^[\\/]{2}/.test(path) || !/^[A-Za-z0-9 _./:\\-]+$/.test(path))
    throw invalidAccount();
  // On a host the grant itself has just written the helper there, in a folder of its own.
  if (!onHost) {
    const stat = await lstat(path).catch(() => undefined);
    if (!stat?.isFile() || relative(path, await realpath(path)) !== '') throw invalidAccount();
  }
  const executable = path.replaceAll('\\', '/').replaceAll(' ', '\\ ');
  return ['credential.useHttpPath=true', 'credential.helper=' + executable];
}

export async function authorized(
  url: URL,
  accountId: string | undefined,
  grant: GitAuthorization,
  onHost = false,
) {
  const host = bareHost(url.hostname);
  const { address, port } = grant;
  if (
    host !== grant.host ||
    port !== Number(url.port || 443) ||
    classifyAddress(address) !== 'global' ||
    (classifyAddress(host) && address !== host)
  ) {
    throw new KodaError('net.ssrf_blocked');
  }
  const ip = address.includes(':') ? '[' + address + ']' : address;
  return [
    ...(host === address ? [] : ['http.curloptResolve=' + host + ':' + port + ':' + ip]),
    ...(await credential(accountId, grant, onHost)),
  ];
}

/** Knowledge reads use a private home even for user-global config and .netrc. */
export function gitEnvironment(
  env: KnowledgeGitDeps['env'],
  platform: string,
  home: string,
  network: boolean,
) {
  return buildChildEnv({
    consumer: 'git',
    platform,
    source: {
      PATH: env.PATH ?? env.Path,
      SystemRoot: env.SystemRoot ?? env.SYSTEMROOT,
      WINDIR: env.WINDIR,
      PATHEXT: env.PATHEXT,
      HOME: home,
      USERPROFILE: home,
      XDG_CONFIG_HOME: home,
      APPDATA: home,
      LOCALAPPDATA: home,
      TMP: home,
      TEMP: home,
      TMPDIR: home,
      LC_ALL: 'C',
    },
    set: {
      ...gitEnv(false),
      GIT_CONFIG_GLOBAL: join(home, 'empty'),
      GIT_ALLOW_PROTOCOL: network ? 'https' : '',
      GIT_OPTIONAL_LOCKS: '0',
      GIT_CEILING_DIRECTORIES: dirname(home),
      GIT_NO_LAZY_FETCH: '1',
    },
  });
}

// Repository configuration, includes, attributes and remote helpers never enter the
// private metadata directory. All driver and URL-specific overrides are therefore empty.
export function hardened(home: string, network?: readonly string[]) {
  const values = [...fixed, 'core.hooksPath=' + join(home, 'hooks')];
  if (network) values.push('protocol.https.allow=always', ...network);
  return [
    '--no-pager',
    '--no-replace-objects',
    ...GIT_HARDENING_ARGS,
    ...values.flatMap((value) => ['-c', value]),
  ];
}
