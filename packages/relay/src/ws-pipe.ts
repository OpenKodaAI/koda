import type { WebSocket } from 'ws';
import type { Clock } from './clock';
import type { Pipe, PipeEvents } from './pipe';
import { RELAY_LIMITS } from './protocol';

/** How long the other end may take to answer a close before its connection is cut. */
const GOODBYE_MS = 500;

/** A WebSocket as a `Pipe`. It asks every 25 s whether the other end lives, and waits for 60 s. */
export function wsPipe(
  ws: WebSocket,
  clock: Clock,
): { pipe: Pipe; listen(events: PipeEvents): void } {
  let closed = false;
  let paused = false;
  let heardAt = clock.now();
  let cancelPing: () => void = () => undefined;
  let cancelIdle: () => void = () => undefined;

  const hear = () => {
    heardAt = clock.now();
  };
  function ping(): void {
    cancelPing = clock.setTimer(RELAY_LIMITS.pingMs, () => {
      ws.ping();
      ping();
    });
  }
  function watch(): void {
    cancelIdle = clock.setTimer(Math.max(heardAt + RELAY_LIMITS.idleMs - clock.now(), 1), () => {
      // Nothing is read of a socket that waits, so its silence says nothing.
      if (paused) hear();
      if (clock.now() - heardAt >= RELAY_LIMITS.idleMs) ws.terminate();
      else watch();
    });
  }
  const still = () => {
    closed = true;
    cancelPing();
    cancelIdle();
  };
  // The event `close` comes after every error.
  ws.on('error', () => undefined);
  ws.on('pong', hear);
  ws.on('ping', hear);
  ping();
  watch();

  return {
    pipe: {
      send(data, sent) {
        if (closed) return;
        ws.send(data, { binary: typeof data !== 'string' }, (error) => {
          if (!error && !closed) sent?.();
        });
      },
      get waiting() {
        return ws.bufferedAmount;
      },
      pause() {
        paused = true;
        ws.pause();
      },
      resume() {
        paused = false;
        hear();
        ws.resume();
      },
      close(code) {
        if (closed) return;
        still();
        // A socket that is not read would never see the answer to its goodbye.
        ws.resume();
        ws.close(code);
        ws.once(
          'close',
          clock.setTimer(GOODBYE_MS, () => ws.terminate()),
        );
      },
    },
    listen(events) {
      ws.on('message', (data: Buffer, isBinary) => {
        if (closed) return;
        hear();
        events.message(isBinary ? data : data.toString('utf8'));
      });
      ws.once('close', () => {
        if (closed) return;
        still();
        events.closed();
      });
    },
  };
}
