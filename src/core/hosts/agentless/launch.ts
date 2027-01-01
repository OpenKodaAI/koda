import { posix } from 'node:path';
import { KodaError } from '../../kernel';
import type { HostFence } from '../ports';
import { launchScript } from './launch-script';
import { BUBBLEWRAP, DOOR_NAME } from './linux-script';
import { SEATBELT } from './mac-script';

const SCRIPTS = { linux: launchScript(BUBBLEWRAP), darwin: launchScript(SEATBELT) };
export type BoxedSystem = keyof typeof SCRIPTS;
export const boxes = (os: string): os is BoxedSystem => Object.hasOwn(SCRIPTS, os);

export interface Launch {
  os: BoxedSystem;
  argv: readonly string[];
  cwd: string;
  fence: HostFence;
  /** The folder of this command among the files of Koda on the host. */
  box: string;
  /** To nothing, to all of the network, to the socket in a folder by a program, or to one port. */
  way: 'none' | 'host' | { bridge: string; door: string } | { port: number };
  /** Folders whose files are not looked at after the command. */
  quiet?: readonly string[];
  terminal?: boolean;
}

/** The name of a socket has to fit into `sockaddr_un` on every system that Koda reaches. */
export const doorFits = (folder: string) => Buffer.byteLength(posix.join(folder, DOOR_NAME)) < 104;

/** The command that runs `argv` in its sandbox. No secret is in it: other users of a host see it. */
export function launchBoxed({
  os,
  argv,
  cwd,
  fence,
  box,
  way,
  quiet = [],
  terminal,
}: Launch): string[] {
  const { bridge, door } =
    typeof way === 'object' && 'door' in way ? way : { bridge: '', door: '' };
  const port = typeof way === 'object' && 'port' in way ? String(way.port) : '';
  const lists = [
    ['r', fence.read],
    ['w', fence.write],
    ['d', fence.denied],
    // The program of the door is one of the files of Koda, which are closed as a whole.
    ['k', bridge ? [...fence.kept, posix.dirname(bridge)] : fence.kept],
    ['q', quiet],
  ] as const;
  const paths = [cwd, ...lists.flatMap(([, list]) => list), ...(door ? [bridge, door] : [])];
  // The script keeps one path on each line.
  if (paths.some((path) => !posix.isAbsolute(path) || /[\n\0]/.test(path) || path === '/'))
    throw new KodaError('guardrail.denied', { params: { reason: 'sandbox_unavailable' } });
  return [
    '/bin/sh',
    '-c',
    SCRIPTS[os],
    'koda',
    box,
    cwd,
    typeof way === 'string' ? way : 'door',
    bridge,
    door || port,
    terminal ? 'pty' : '',
    ...lists.flatMap(([name, list]) => list.flatMap((path) => [name, path])),
    '--',
    ...argv,
  ];
}

/** The way out as programs know it. The credential is one of this command alone (L09 §5.11). */
export function doorVariables(proxyUrl: string, port: number): Record<string, string> {
  const { username, password } = new URL(proxyUrl);
  const at = `${username}:${password}@127.0.0.1:${port}`;
  const http = `http://${at}`;
  const socks = `socks5h://${at}`;
  return {
    HTTP_PROXY: http,
    HTTPS_PROXY: http,
    http_proxy: http,
    https_proxy: http,
    ALL_PROXY: socks,
    all_proxy: socks,
  };
}
