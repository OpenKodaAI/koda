import { KodaError, type Clock } from '../../kernel';
import type { ProbeRunner } from '../ports';
import type { ProcessProbe } from '../tree-ports';
import { linuxProbe } from './linux';
import { macosProbe } from './macos';
import { windowsProbe } from './windows';

/** How each system lists its processes (L22 §5.3). */
export function createProcessProbe(deps: {
  platform: NodeJS.Platform;
  clock: Clock;
  runner: ProbeRunner;
  env: Readonly<Record<string, string | undefined>>;
}): ProcessProbe {
  switch (deps.platform) {
    case 'linux':
      return linuxProbe();
    case 'darwin':
      return macosProbe(deps.runner);
    case 'win32':
      return windowsProbe({
        clock: deps.clock,
        systemRoot: deps.env['SystemRoot'] ?? 'C:\\Windows',
      });
    default: {
      const unavailable = () =>
        Promise.reject(new KodaError('core.internal', { detail: 'no process table' }));
      return { open: unavailable, tree: unavailable, close: () => undefined };
    }
  }
}
