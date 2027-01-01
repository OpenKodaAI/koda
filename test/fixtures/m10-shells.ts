import { EventEmitter } from 'node:events';
import { realClock } from '../../src/core/kernel';
import { createDesktopPtyBridge, PtyCommand } from '../../src/core/terminals';

/** Shells that only keep what was typed into them, behind the real bridge to a PTY host. */
export function fakeShells() {
  const typed: string[] = [];
  function port() {
    const events = new EventEmitter();
    const reply = (id: number, data: object) =>
      setImmediate(() => events.emit('message', { id, ...data }));
    return Object.assign(events, {
      close() {
        events.emit('close');
      },
      postMessage(message: unknown) {
        const cmd = PtyCommand.parse(message);
        if (cmd.op === 'spawn') reply(cmd.id, { op: 'ready', pid: 4242 });
        if (cmd.op === 'write') typed.push(cmd.data);
        if (cmd.op === 'kill') reply(cmd.id, { op: 'exit', code: null });
        if (cmd.op === 'snapshot')
          reply(cmd.id, {
            op: 'snapshot',
            ticket: cmd.ticket,
            value: { kind: 'snapshot', seq: 1, data: '' },
          });
      },
    });
  }
  return {
    typed: () => typed.join(''),
    /** One for each Core. */
    bridge: () => createDesktopPtyBridge(realClock, port),
  };
}
