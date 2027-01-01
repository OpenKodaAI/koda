import { EventEmitter } from 'node:events';
import { vi } from 'vitest';
import type { Clock } from '../../src/core/kernel';
import type * as Terminals from '../../src/core/terminals';

const commands = vi.hoisted(() => new WeakMap<Clock, string[][]>());

// Observe only the reviewed command at the PTY host boundary, without starting a real login.
function terminalHost(launches: string[][]): Terminals.PtyPort {
  const port = new EventEmitter();
  return Object.assign(port, {
    postMessage(frame: Terminals.PtyCommand) {
      if (frame.op !== 'spawn') return;
      launches.push([frame.command, ...frame.args]);
      port.emit('message', { op: 'ready', id: frame.id, pid: 42 });
      port.emit('message', { op: 'exit', id: frame.id, code: 0 });
    },
    close() {
      port.removeAllListeners();
    },
  });
}

vi.mock('../../src/core/terminals', async (original) => {
  const terminals = await original<typeof Terminals>();
  return {
    ...terminals,
    createNodePtyBridge(clock: Clock) {
      const launches: string[][] = [];
      commands.set(clock, launches);
      return terminals.createDesktopPtyBridge(clock, () => terminalHost(launches));
    },
  };
});

export function loginCommands(clock: Clock) {
  const launches = commands.get(clock);
  if (!launches) throw new Error('Expected the synthetic PTY for this desktop');
  return launches;
}
