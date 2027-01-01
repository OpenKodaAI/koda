import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { createDeskPlatform } from '../../computer';
import {
  atConsole,
  createHostDesk,
  createMacDesk,
  createWindowsDesk,
  type StartChild,
} from '../../host-side/computer';
import { hashApp } from '../../hosts';
import { KodaError } from '../../kernel';
import type { ProcessSpawner } from '../../processes';
import { createLanguages } from '../../settings';
import type { HostComputer } from './m10-computer-host';
import type { Kernel } from './types';

type Desk = ReturnType<typeof createDeskPlatform>;

/**
 * The screen of the user of this host, for the runs of its desktop (L23 §5.11). On Linux
 * `koda-desk` is a child of this Core. macOS and Windows let nobody at a screen who is not in the
 * session of the person, so the system starts it there and a child of this Core carries its lines.
 */
export function deskHere(
  k: Pick<Kernel, 'clock' | 'db' | 'meta' | 'ports' | 'opened'>,
  look: HostComputer['look'],
  spawner: ProcessSpawner,
): Omit<Desk, 'close'> & { close(): Promise<void> } {
  const { clock, ports, opened } = k;
  const system = ports.runtime.platform;
  const platform = system === 'darwin' || system === 'win32' ? system : 'linux';
  /** What runs for the screen now. Null: this Core ends, and starts nothing more. */
  let running: Map<{ stop(): Promise<unknown> }, Promise<unknown>> | null = new Map();
  const home = ports.osUser.homeDir ?? homedir();
  const systemRoot = process.env['SystemRoot'] ?? 'C:\\Windows';
  const env: Record<string, string> =
    platform === 'win32' ? { USERPROFILE: home, SystemRoot: systemRoot } : { HOME: home };
  const spawn: StartChild = async (command, args) => {
    if (!running) throw new KodaError('computer.driver_failed');
    const child = await spawner.spawn({
      ...{ owner: 'tool', runId: null, stepId: null, sandboxed: false, stdin: 'pipe' },
      ...{ command, args, cwd: home, env },
    });
    if (running) {
      const over = child.exited.catch(() => undefined).then(() => running?.delete(child));
      running.set(child, over);
      return child;
    }
    await child.stop();
    throw new KodaError('computer.driver_failed');
  };

  // `~/.koda/n/<ns>/data` is the data of this Core, and `run` is beside it (L24b §2.6).
  const space = dirname(opened.layout.root);
  const [bin, uid] = [join(home, '.koda', 'bin'), process.getuid?.() ?? -1];
  const own = { clock, spawn, run: join(space, 'run'), namespace: basename(space) };
  const ways = {
    linux: () => createHostDesk({ bin, uid, screen: look, spawn }),
    win32: () => createWindowsDesk({ ...own, bin, systemRoot, random: randomBytes }),
    darwin: () =>
      createMacDesk({
        ...{ ...own, uid, folder: join(home, '.koda', 'desk'), random: randomBytes },
        ...{ hashOf: hashApp, present: () => atConsole(uid) },
      }),
  };
  const made = createDeskPlatform({
    ...{ clock, platform, open: ways[platform]() },
    // The desktop saw the person of a Mac and of Windows. Whether they are there now shows at a start.
    screen: () => platform !== 'linux' || look()?.kind === 'x11',
    // The desktop says in which language its agents speak, and nothing about its own.
    locale: createLanguages(k).agents,
  });
  return {
    ...made,
    /** The program has let go of every key and is gone, also one that was about to start. */
    async close() {
      made.close();
      const left = running ?? new Map<never, never>();
      running = null;
      for (const child of left.keys()) void child.stop().catch(() => undefined);
      await Promise.all(left.values());
    },
  };
}
