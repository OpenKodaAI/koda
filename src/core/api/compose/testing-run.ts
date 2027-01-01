import { RUN_TERMINAL_STATES, type RunState } from '@koda/contracts/entities/session';
import type { Core } from './types';

const terminal = new Set<RunState>(RUN_TERMINAL_STATES);

export async function terminalRun(
  core: Pick<Core, 'db' | 'bus'>,
  id: string,
  signal: AbortSignal,
): Promise<RunState> {
  const status = core.db.conn.prepare('select status from runs where id=?').pluck();
  const state = await committed(core, signal, () => {
    const current = status.get(id) as RunState | undefined;
    if (!current) return null;
    return terminal.has(current) ? current : undefined;
  });
  if (!state) throw new Error('Run disappeared before completion.');
  return state;
}

export function committed<T>(
  core: Pick<Core, 'bus'>,
  signal: AbortSignal,
  read: () => T | undefined,
): Promise<T> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const check = () => {
      const result = read();
      if (result === undefined) return;
      close();
      resolve(result);
    };
    const off = core.bus.on('feed.appended', check);
    function abort() {
      close();
      reject(signal.reason);
    }
    function close() {
      off();
      signal.removeEventListener('abort', abort);
    }
    signal.addEventListener('abort', abort, { once: true });
    // A fast producer can commit before its caller subscribes.
    check();
  });
}
