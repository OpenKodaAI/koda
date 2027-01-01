import { stat } from 'node:fs/promises';
import type { HostRecord } from '../../record';
import { LinkFailure } from '../failure';
import { configFile, pathSetting, runTool, setting } from './tools';
import type { ProxyRunner } from '../transport';

/** What the user's file makes of a host, in the words of the user's own `ssh` (L24b §5.2). */

/**
 * They win over the file. What the user's `ssh` does on this computer is the user's choice. What
 * reaches the host is Koda's.
 */
export const FIXED: readonly string[] = [
  '-T',
  ...['ForwardAgent=no', 'ForwardX11=no', 'ClearAllForwardings=yes', 'RemoteCommand=none'].flatMap(
    (option) => ['-o', option],
  ),
  ...['-o', 'RequestTTY=no'],
];

export interface SystemTarget {
  /** Everything before the options of one command. */
  args: readonly string[];
  destination: string;
  username: string;
  address: string;
  port: number;
  /** The name that `ssh` puts in a question about this host. */
  asks: string;
  keyAlias?: string;
  aliveSeconds: number;
}

type Row = Pick<HostRecord, 'alias' | 'address' | 'username' | 'port' | 'auth' | 'keyPath'>;

/** The row wins over the file, except about the port 22. */
function ofRow(host: Row): { args: string[]; destination: string } {
  const destination = host.alias ?? host.address;
  if (!destination) throw new LinkFailure('needs-user', 'host.invalid');
  const args = [
    ...(host.username === null ? [] : setting('User', host.username)),
    ...(host.port === 22 ? [] : setting('Port', String(host.port))),
    ...(host.alias !== null && host.address !== null ? pathSetting('HostName', host.address) : []),
    ...(host.auth === 'key' && host.keyPath !== null
      ? pathSetting('IdentityFile', host.keyPath)
      : []),
  ];
  return { args, destination };
}

const unsupported = (directive: string) =>
  new LinkFailure('needs-user', 'host.ssh_config_unsupported', { params: { directive } });

/** Directives that would send something of this computer or start another command there. */
const REFUSED = [
  ['sendenv', 'SendEnv'],
  ['setenv', 'SetEnv'],
  ['remotecommand', 'RemoteCommand'],
] as const;

/** The key check of Koda needs OpenSSH 8.5. */
const NEEDS = '/bin/false %I';

export async function systemTarget(
  host: Row,
  { runner, home }: { runner: ProxyRunner; home: string },
): Promise<SystemTarget> {
  // The same file that the built-in client reads. The file of the system is read by neither.
  const file = configFile(home);
  const there = await stat(file).then(
    (found) => found.isFile(),
    () => false,
  );
  const row = ofRow(host);
  const args = ['-F', there ? file : 'none', ...FIXED, ...row.args];
  const { code, stdout, stderr } = await runTool(runner, 'ssh', [
    '-G',
    ...args,
    ...['-o', `KnownHostsCommand=${NEEDS}`],
    '--',
    row.destination,
  ]);
  if (code !== 0) {
    const bad = /(?:bad configuration option|unsupported option)[^A-Za-z]*([A-Za-z0-9]{1,40})/i;
    throw unsupported(bad.exec(stderr)?.[1] ?? 'ssh');
  }
  const found = new Map<string, string>();
  for (const line of stdout.split(/\r?\n/)) {
    const at = line.indexOf(' ');
    if (at > 0 && !found.has(line.slice(0, at))) found.set(line.slice(0, at), line.slice(at + 1));
  }
  for (const [key, directive] of REFUSED) {
    const value = found.get(key);
    if (value !== undefined && value !== 'none') throw unsupported(directive);
  }
  const address = found.get('hostname') ?? row.destination;
  const keyAlias = found.get('hostkeyalias');
  return {
    args,
    destination: row.destination,
    username: found.get('user') ?? '',
    address,
    port: Number(found.get('port') ?? 22),
    asks: keyAlias ?? address,
    ...(keyAlias === undefined ? {} : { keyAlias }),
    aliveSeconds: Number(found.get('serveraliveinterval') ?? 0),
  };
}
