import { posix, win32 } from 'node:path';
import {
  HostCapabilitiesSchema,
  type HostCapabilities,
} from '@koda/contracts/entities/host-capabilities';
import type { HostTarget } from '@koda/contracts/host-builds';
import { KodaError, toIso } from '../../kernel';
import { compiledFor, HostPathSchema, hostTargetOf } from '../install';
import { AGENT_CLIS, FORGE_CLIS, PROBE_MARK } from './posix-script';

/**
 * What the lines of a probe say. They come from another computer: a line counts only in the exact
 * form that the script writes, and a value that does not fit is a value the host did not give.
 */

export interface Forwards {
  remoteTcp: boolean;
  streamLocal: boolean;
}

/** Whether this Koda has the program that leads out of a sandbox on such a host. */
export type Bridged = (target: HostTarget) => boolean;

/** The last value of each name. The lists keep all of theirs. */
export function readLines(text: string) {
  const all = new Map<string, string[]>();
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith(`${PROBE_MARK} `)) continue;
    const [, name = '', ...rest] = line.split(' ');
    // A host is no reason to keep a control character.
    const value = rest
      .join(' ')
      .replace(/[^\P{C}]/gu, '')
      .trim();
    if (value !== '') all.set(name, [...(all.get(name) ?? []), value]);
  }
  return {
    one: (name: string) => all.get(name)?.at(-1),
    all: (name: string) => all.get(name) ?? [],
  };
}
type Lines = ReturnType<typeof readLines>;

const WINDOWS_FOLDER = /^[A-Za-z]:\\[^<>:"|?*]+$/;

const label = (value: string | undefined) => (value ? value.slice(0, 200) : undefined);
const version = (value: string | undefined) => {
  const found = /\d[0-9A-Za-z.+-]*/.exec(value ?? '')?.[0];
  return found === undefined ? null : found.slice(0, 64);
};
/** Null when it is no whole number of the range. */
function count(value: string | undefined, most: number, times = 1): number | null {
  const found = /^\d{1,16}$/.test(value ?? '') ? Number(value) * times : NaN;
  return Number.isSafeInteger(found) && found >= 1 && found <= most ? found : null;
}
/** Where this user's own files are. A Windows host always says all three (L24b §5.30). */
function folders(lines: Lines, windows: boolean): Pick<HostCapabilities, 'folders'> {
  const folder = (value: string | undefined) => {
    if (windows) {
      // A profile on a server cannot be reached by the file transfer.
      return value !== undefined && value.length <= 1_024 && WINDOWS_FOLDER.test(value)
        ? value
        : null;
    }
    const found = HostPathSchema.safeParse(value);
    return found.success ? found.data : null;
  };
  const home = folder(lines.one('home'));
  if (home === null) return {};
  const moved = {
    ...optional('config', folder(lines.one('config'))),
    ...optional('data', folder(lines.one('data'))),
  };
  return { folders: { home, ...moved } };
}
const optional = <K extends string>(name: K, value: string | null | undefined) =>
  (value ? { [name]: value } : {}) as Partial<Record<K, string>>;

/** `<name> <version> <path>`, with the version left out when the program did not say it. */
function agents(lines: Lines, isPath: (path: string) => boolean): HostCapabilities['agentClis'] {
  const found = lines.all('agent').flatMap((line) => {
    const [, name, said, path = ''] = /^(\S+) +(?:(\d\S*) +)?(.+)$/.exec(line) ?? [];
    const known = AGENT_CLIS.find((one) => one === name);
    return known && isPath(path) && path.length <= 4_096
      ? [{ name: known, version: version(said), path }]
      : [];
  });
  return found.slice(0, 64);
}

const forges = (lines: Lines): HostCapabilities['forgeClis'] =>
  lines.all('forge').flatMap((line) => {
    const [name, said] = line.split(/ +/);
    const known = FORGE_CLIS.find((one) => one === name);
    return known ? [{ name: known, version: version(said) }] : [];
  });

/** Every other POSIX system with a screen has an X server. */
const SCREENS: Readonly<Record<string, 'aqua' | 'x11'>> = { Darwin: 'aqua' };
/** The screen where this user is logged in, of the one kind that the system can have. */
const displayOf = (lines: Lines, kind: 'aqua' | 'win-interactive' | 'x11' = 'x11') =>
  lines.all('display').includes(kind) ? kind : null;

const SANDBOX_REASONS: Readonly<Record<string, string>> = {
  bwrap_missing: 'guardrails.sandbox.reason.bwrap_missing',
  userns_restricted: 'guardrails.sandbox.reason.userns_restricted',
  seatbelt_failed: 'guardrails.sandbox.reason.seatbelt_failed',
  unsupported: 'guardrails.sandbox.reason.host_unsupported',
};

/**
 * `relay` is the way of an allowed host out of the sandbox (§5.7). On Linux that takes a program on
 * the host. It goes there with the first command, which also takes back the yes of a host where it
 * does not run.
 */
function sandboxOf(
  lines: Lines,
  { os, arch, bridged }: { os: string; arch: string; bridged: Bridged },
  forwards: Forwards,
): HostCapabilities['sandbox'] {
  const said = lines.one('sandbox') ?? 'unsupported';
  const target = compiledFor(hostTargetOf(os, arch, lines.one('glibc') !== undefined));
  const relay =
    os === 'Darwin' ? forwards.remoteTcp : forwards.streamLocal && !!target && bridged(target);
  if (said === 'bwrap' || said === 'seatbelt') return { mechanism: said, relay };
  const reasonKey = SANDBOX_REASONS[said] ?? SANDBOX_REASONS['unsupported'];
  return { mechanism: null, relay, ...(reasonKey ? { reasonKey } : {}) };
}

/** What the `portable` bundle needs of a host that no other one is built for (§5.29). */
function portable(
  lines: Lines,
  { os, arch }: { os: string; arch: string },
): Pick<HostCapabilities, 'portable'> {
  if (hostTargetOf(os, arch, lines.one('glibc') !== undefined) !== 'portable') return {};
  const there = new Set(lines.all('portable'));
  return { portable: { node: there.has('node'), script: there.has('script') } };
}

/** Undefined when the probe did not come to its end. */
export function readFacts(
  platform: 'posix' | 'windows',
  text: string,
  { forwards, now, bridged }: { forwards: Forwards; now: number; bridged: Bridged },
): HostCapabilities | undefined {
  const lines = readLines(text);
  if (lines.one('done') !== '1') return undefined;
  const mode = lines.one('mode');
  if (platform === 'windows' && mode !== undefined && mode !== 'FullLanguage')
    throw new KodaError('host.windows_policy', { params: { policy: mode.slice(0, 64) } });

  const tools = new Set(lines.all('tool'));
  const os = label(lines.one('os')) ?? 'unknown';
  const arch = label(lines.one('arch')) ?? 'unknown';
  const windows = platform === 'windows';
  const memory =
    count(lines.one('memBytes'), Number.MAX_SAFE_INTEGER) ??
    count(lines.one('memKiB'), Number.MAX_SAFE_INTEGER, 1_024);
  return HostCapabilitiesSchema.parse({
    platform,
    os,
    arch,
    shell: (lines.one('shell') ?? '').slice(0, 4_096),
    ...folders(lines, windows),
    ...optional('osVersion', version(lines.one('osver'))),
    ...optional('glibc', lines.one('glibc') && version(lines.one('glibc'))),
    ...optional('git', version(lines.one('git'))),
    ...optional('node', version(lines.one('node'))),
    ...optional('uv', version(lines.one('uv'))),
    ...(windows ? {} : portable(lines, { os, arch })),
    tmux: tools.has('tmux'),
    rg: tools.has('rg'),
    docker: tools.has('docker'),
    watch: tools.has('inotifywait') || tools.has('fswatch') ? 'native' : 'polling',
    sandbox: sandboxOf(lines, { os, arch, bridged }, forwards),
    forwards,
    display: {
      kind: displayOf(lines, windows ? 'win-interactive' : SCREENS[os]),
      permissions: null,
    },
    agentClis: agents(lines, windows ? win32.isAbsolute : posix.isAbsolute),
    forgeClis: forges(lines),
    // The second tier of §5.30. The first one follows from an upload, not from a probe.
    ...(windows
      ? {
          windows: {
            driver: 'powershell',
            detach: lines.one('detach') === 'scheduled-task' ? 'scheduled-task' : 'none',
            treeKill: 'taskkill',
            atomicWrite: 'replace',
            durableTerminals: false,
            gitCredential: 'env',
            cliHelper: false,
            crashDumpGuard: false,
          },
        }
      : { posix: { supervisor: 'sh' } }),
    cpus: count(lines.one('cpus'), 4_096),
    memTotalBytes: memory,
    probedAt: toIso(now),
  });
}

/** The folder that the POSIX probe made for the socket test, when it is one of its own. */
export function tempFolder(text: string): string | undefined {
  const path = readLines(text).one('temp');
  return path !== undefined && /^\/[^\0]*\/koda-probe\.[0-9A-Za-z]{6}$/.test(path)
    ? path
    : undefined;
}
