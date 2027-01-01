import type { DriverRequest } from '@koda/contracts/computer-driver';
import type { DriverPort } from './port';

type Asked = DriverRequest;

/** The other end of a driver's port (imported only by `*.test.ts`). */
export function fakeDriverPort(
  answer: (request: Asked) => unknown = ({ op }) =>
    op === 'open' ? {} : op === 'activity' ? { lastInjectedAt: null, cursor: null } : null,
) {
  const listeners = { message: [] as ((event: unknown) => void)[], close: [] as (() => void)[] };
  const asked: Asked[] = [];
  const state = { closed: false, silent: false };
  const say = (message: unknown) => {
    for (const listener of listeners.message) listener({ data: message });
  };
  const port: DriverPort = {
    postMessage(value) {
      const request = value as Asked;
      asked.push(request);
      if (state.silent) return;
      const value_ = answer(request);
      queueMicrotask(() =>
        say(
          typeof value_ === 'string'
            ? { id: request.id, ok: false, code: value_ }
            : { id: request.id, ok: true, value: value_ },
        ),
      );
    },
    on(event, listener) {
      (listeners[event] as unknown[]).push(listener);
    },
    close: () => void (state.closed = true),
  };
  return {
    port,
    asked,
    state,
    say,
    /** The process ended. */
    die: () => listeners.close.forEach((listener) => listener()),
  };
}
