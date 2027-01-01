import type * as z from 'zod';
import { unpack } from './core-scripts';
import { download, inspect, place, verify, type PlacedFiles } from './place-scripts';
import type { InstallHost, RuntimePin } from './ports';
import * as posix from './run-scripts';
import { claimRuntimes, pruneRuntimes, unpackRuntime } from './runtime-scripts';
import { HostPathSchema, prelude } from './shell';
import * as windowsPlace from './windows/place-scripts';
import * as windowsRun from './windows/run-scripts';
import { temporaryOf, WindowsPathSchema, wrap } from './windows/shell';

/** The scripts of a step for one kind of host. Each of them answers in the words of `answerOf`. */
export interface HostScripts {
  /** The whole input of a script whose answer begins with this mark. */
  wrap(mark: string, script: string, look?: boolean): string;
  /** What the host says about its own folders. */
  path: z.ZodType<string>;
  separator: '/' | '\\';
  /** The folder of a version while it is not whole. */
  temporary(name: string, namespace: string, ulid: string): string;
  inspect(files: PlacedFiles): string;
  download(files: PlacedFiles, url: string): string;
  verify(files: PlacedFiles): string;
  unpackCore(files: PlacedFiles): string;
  place(files: PlacedFiles): string;
  keyFolder(namespace: string): string;
  key(namespace: string, temporary: string): string;
  isThere(namespace: string): string;
  recorded(namespace: string): string;
  port(namespace: string): string;
  stop(namespace: string): string;
  record(namespace: string, version: string, temporary: string): string;
  prune: string;
  /** Node or uv for MCP servers (§5.34). */
  unpackRuntime(kind: RuntimePin['kind'], version: string): (files: PlacedFiles) => string;
  claimRuntimes(namespace: string, names: readonly string[], temporary: string): string;
  pruneRuntimes: string;
  remove(namespace: string): string;
}

const POSIX: HostScripts = {
  ...posix,
  ...{ inspect, download, verify, place, unpackCore: unpack },
  ...{ unpackRuntime, claimRuntimes, pruneRuntimes },
  wrap: (mark, script) => prelude(mark) + script,
  path: HostPathSchema,
  separator: '/',
  temporary: (name, namespace, ulid) => `${name}.tmp-${namespace}-${ulid}`,
};
const WINDOWS: HostScripts = {
  ...windowsRun,
  ...windowsPlace,
  wrap,
  path: WindowsPathSchema,
  separator: '\\',
  temporary: temporaryOf,
};

export const isWindows = ({ target }: Partial<Pick<InstallHost, 'target'>>): boolean =>
  target?.startsWith('win32') ?? false;
/** Without a target the host is one of POSIX whose processor nobody asked for. */
export const scriptsOf = (host: Partial<Pick<InstallHost, 'target'>>): HostScripts =>
  isWindows(host) ? WINDOWS : POSIX;
