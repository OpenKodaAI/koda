import { createRequire } from 'node:module';
import * as z from 'zod';

/**
 * Who shares the console of a ConPTY session on Windows (R4085). `node-pty` asks a second process,
 * which it starts with `process.execPath`. In the desktop app that is Koda itself, and with the
 * `RunAsNode` fuse off a second Koda would start. This process has no console of its own there, so
 * it can join the one of the shell for a moment and read the list itself.
 */
const Pid = z.int().min(1);
const NativeModule = z.object({
  module: z.object({ getConsoleProcessList: z.custom<(pid: number) => unknown>(isFunction) }),
});
/** The private parts of `node-pty` 1.1.0 that this file takes over. */
const Terminal = z.object({
  _agent: z.looseObject({
    _innerPid: Pid,
    _getConsoleProcessList: z.custom<() => Promise<number[]>>(isFunction),
  }),
});

function isFunction(value: unknown): boolean {
  return typeof value === 'function';
}

const load = createRequire(import.meta.url);
function nativeList(shell: number): unknown {
  const utils = load('node-pty/lib/utils') as { loadNativeModule(name: string): unknown };
  return NativeModule.parse(
    utils.loadNativeModule('conpty_console_list'),
  ).module.getConsoleProcessList(shell);
}

/** The processes to end. This process is on the console while it reads, so it takes itself out. */
export function consoleProcesses(
  shell: number,
  list: (shell: number) => unknown = nativeList,
  self = process.pid,
): number[] {
  try {
    const found = z
      .array(Pid)
      .parse(list(shell))
      .filter((pid) => pid !== self);
    return found.length ? found : [shell];
  } catch {
    // The shell ended first, or Windows refused. Closing the console tells the others to end.
    return [shell];
  }
}

export interface ConsoleHost {
  platform: NodeJS.Platform;
  /** Whether the program of this process is the app and not Node. */
  desktop: boolean;
}

/** Makes `pty.kill()` read the list in this process. Node keeps the way of the package. */
export function readConsoleHere(
  pty: unknown,
  host: ConsoleHost = {
    platform: process.platform,
    desktop: process.versions.electron !== undefined,
  },
  list?: (shell: number) => unknown,
): void {
  if (host.platform !== 'win32' || !host.desktop) return;
  Terminal.parse(pty);
  const owner = (pty as z.infer<typeof Terminal>)._agent;
  owner._getConsoleProcessList = () => Promise.resolve(consoleProcesses(owner._innerPid, list));
}
