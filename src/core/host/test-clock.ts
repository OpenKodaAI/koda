import { createServer, type Server } from 'node:net';
import { realClock, runTimer, type Clock } from '../kernel';

/**
 * The clock of a host in the container tests (R4472): hours have to pass there while both Cores run
 * for real. It goes on by itself, and a test moves it over a socket. Only a test build has it, and
 * the check of a host bundle looks for this function (`scripts/host-bundle/check.ts`).
 */
export function steeredClock(base: Clock): Clock & { sleep(ms: number): void } {
  let ahead = 0;
  const pending = new Set<{ due: number; run(): void; arm(): void }>();
  const now = () => base.now() + ahead;
  return {
    now,
    // Its timers count the sleep too, and spans are measured beside them.
    monotonic: () => base.monotonic() + ahead,
    zone: () => base.zone(),
    refreshZone: () => base.refreshZone?.(),
    setTimer(ms, fn) {
      let cancel = () => {};
      const timer = {
        due: now() + Math.max(0, ms),
        run() {
          pending.delete(timer);
          cancel();
          runTimer(fn);
        },
        arm() {
          cancel();
          cancel = base.setTimer(Math.max(0, timer.due - now()), timer.run);
        },
      };
      pending.add(timer);
      timer.arm();
      return () => {
        pending.delete(timer);
        cancel();
      };
    },
    /** As a computer that slept: what was due meanwhile runs once, now. */
    sleep(ms) {
      ahead += ms;
      const due = [...pending].filter((timer) => timer.due <= now());
      for (const timer of due.sort((a, b) => a.due - b.due)) if (pending.has(timer)) timer.run();
      for (const timer of pending) timer.arm();
    },
  };
}

/** Each line is a number of milliseconds to sleep. The answer is the time after it. */
export function clockFromSocket(path: string): { clock: Clock; server: Server } {
  const clock = steeredClock(realClock);
  const server = createServer((socket) => {
    let text = '';
    socket.setEncoding('utf8');
    socket.on('error', () => undefined);
    socket.on('data', (chunk: string) => {
      const lines = (text + chunk).split('\n');
      text = lines.pop() ?? '';
      for (const line of lines) {
        const ms = Number(line);
        if (!Number.isSafeInteger(ms) || ms < 0) return void socket.destroy();
        clock.sleep(ms);
        socket.write(`${clock.now()}\n`);
      }
    });
  });
  server.listen(path);
  // The process ends by its own rules, not because of this server.
  server.unref();
  return { clock, server };
}
