import { join } from 'node:path';
import { utilityProcess, type MessagePortMain } from 'electron';
import { selectBaseEnvironment } from '@koda/contracts/security/child-env';
import { crashHandler } from '../child-env';
import type { DriverEvents, DriverProcess } from './drivers';

/** Starts `src/driver/entry.ts` (ADR 0192). What it prints goes nowhere: it could hold text. */
export function forkDriver(
  events: DriverEvents,
  from: NodeJS.ProcessEnv = process.env,
): DriverProcess<MessagePortMain> {
  // The last two lead to the portal of a Wayland session (L23 §5.4).
  const extra =
    process.platform === 'linux'
      ? ['XAUTHORITY', 'DBUS_SESSION_BUS_ADDRESS', 'XDG_SESSION_TYPE']
      : crashHandler(process.platform);
  const env = selectBaseEnvironment(from, process.platform, extra);
  for (const name of Object.keys(env)) if (/proxy$/i.test(name)) delete env[name];
  const child = utilityProcess.fork(join(import.meta.dirname, 'computer-driver.js'), [], {
    serviceName: 'Koda Computer Driver',
    stdio: 'ignore',
    env,
  });
  let killed = false;
  child.on('message', (message: unknown) => {
    if (!killed) events.message(message);
  });
  child.once('exit', () => events.exit());
  const kill = () => {
    const { pid } = child;
    if (pid === undefined) return;
    try {
      // `kill()` is SIGTERM on POSIX, which a call that hangs never sees.
      if (process.platform === 'win32') child.kill();
      else process.kill(pid, 'SIGKILL');
    } catch {
      // Already gone.
    }
  };
  return {
    post: (message, ports) => {
      if (!killed) child.postMessage(message, ports);
    },
    kill() {
      killed = true;
      // It has no pid before it started.
      if (child.pid === undefined) child.once('spawn', kill);
      else kill();
    },
  };
}
