import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeClock } from './clock';
import { createEventBus, type KernelEvents } from './event-bus';
import { createTestIdGenerator } from './ids';
import { createLogger, memorySink } from './logger';

/** Test helpers shared by Core module tests. Not exported from `index.ts`. */

/**
 * A new temp directory, as the OS names it on disk: the OS temp dir is often reached through a
 * link (`/var` → `/private/var` on macOS) or an 8.3 short name (`RUNNER~1` on Windows), and the
 * Core stores real paths, so expectations are built from the real path.
 */
export function realTempDir(prefix: string): string {
  return realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
}

const HELD = ['EBUSY', 'EPERM', 'ENOTEMPTY', 'EMFILE', 'ENFILE'];
/** Does it again while another thread, a program or a scanner holds the file, about 10 s in all. */
export function onceFree<T>(act: () => T): T {
  const pause = new Int32Array(new SharedArrayBuffer(4));
  for (let left = 50; ; left -= 1) {
    try {
      return act();
    } catch (error) {
      const { code = '' } = error as NodeJS.ErrnoException;
      if (left === 0 || !HELD.includes(code)) throw error;
      Atomics.wait(pause, 0, 0, 200);
    }
  }
}

/**
 * Removes a test directory. Close every database and file in it first: Windows refuses to delete
 * an open file (`EBUSY`), and the folder of a process that was stopped until the system has ended
 * it. The retries of `rmSync` count for each file, so a program that lived on with many of them
 * would hold a test for minutes.
 */
export function removeDir(path: string): void {
  onceFree(() => rmSync(path, { recursive: true, force: true }));
}

export function tempDir(prefix = 'koda-test-'): { path: string; cleanup(): void } {
  const path = realTempDir(prefix);
  return { path, cleanup: () => removeDir(path) };
}

export function testKernel(start?: number) {
  const clock = new FakeClock(start);
  const sink = memorySink();
  return {
    clock,
    sink,
    logger: createLogger({ clock, sinks: [sink], level: 'debug' }),
    ids: createTestIdGenerator(clock),
    bus: createEventBus<KernelEvents>(),
  };
}

/**
 * Waits for `promise` while driving `clock`: each event-loop turn it advances fake time by `stepMs`
 * only when a fake timer is due within `horizonMs`. Turns spent on real asynchronous work (scrypt on
 * the libuv pool, file I/O) consume no budget, so a slow runner cannot exhaust the budget before
 * the work arms its fake timer (the cause of the intermittent M3 row-mac hang). `maxMs` caps the fake
 * time advanced in total; past it the helper rejects instead of waiting forever.
 */
export async function settleOnClock<T>(
  clock: FakeClock,
  promise: Promise<T>,
  options: { stepMs?: number; maxMs?: number; horizonMs?: number } = {},
): Promise<T> {
  const stepMs = options.stepMs ?? 10;
  const maxMs = options.maxMs ?? 20_000;
  const horizonMs = options.horizonMs ?? maxMs;
  let done = false;
  promise.then(
    () => (done = true),
    () => (done = true),
  );
  let advanced = 0;
  while (!done) {
    await new Promise<void>((resolve) => setImmediate(resolve));
    if (done) break;
    const due = clock.nextDueIn();
    if (due === undefined || due > horizonMs) continue;
    if (advanced >= maxMs) {
      throw new Error(`settleOnClock: not settled after ${advanced} ms of fake time`);
    }
    clock.advance(stepMs);
    advanced += stepMs;
  }
  return promise;
}

/**
 * M3 (breakdown §2.6): a sandbox stand-in that records every profile it was asked to apply and
 * never confines (`wrap` returns the command unchanged). Structurally matches `sandbox`'s port.
 */
export function fakeSandbox(status: 'active' | 'unavailable' | 'unsandboxed' = 'active') {
  const profiles: { command: string; args: readonly string[]; profile: unknown }[] = [];
  return {
    profiles,
    status: () => status,
    wrap(command: string, args: readonly string[], profile: unknown) {
      if (status === 'unavailable') return null;
      profiles.push({ command, args, profile });
      return { command, args: [...args] };
    },
  };
}

/**
 * M3: the macOS guardrail-anchor bridge stand-in (`vault.anchorRead/Write/Delete`, L01 §3.6).
 * `supported: false` answers like Windows and Linux (`{ unsupported: true }`); `delayMs` with a
 * clock models a slow Keychain (L03 AC on a 50 ms anchor write).
 */
export function fakeAnchor(
  options: { supported?: boolean; delayMs?: number; clock?: FakeClock } = {},
) {
  const supported = options.supported ?? true;
  let value: string | null = null;
  const writes: string[] = [];
  const wait = () =>
    options.delayMs && options.clock
      ? new Promise<void>((resolve) => options.clock?.setTimer(options.delayMs ?? 0, resolve))
      : Promise.resolve();
  return {
    writes,
    get value() {
      return value;
    },
    async read(): Promise<{ anchor: string | null } | { unsupported: true }> {
      await wait();
      return supported ? { anchor: value } : { unsupported: true };
    },
    async write(anchor: string): Promise<{ ok: true } | { unsupported: true }> {
      await wait();
      if (!supported) return { unsupported: true };
      value = anchor;
      writes.push(anchor);
      return { ok: true };
    },
    async delete(): Promise<{ ok: true } | { unsupported: true }> {
      await wait();
      if (!supported) return { unsupported: true };
      value = null;
      return { ok: true };
    },
  };
}

/**
 * Where the real-sandbox suites must run (L09 §10 `[linux-ci]`, `[macos-ci]`; adv-m3 guardrails
 * #18): with `KODA_REQUIRE_SANDBOX=1` (set by the Linux and macOS CI jobs) a sandbox that does not
 * start fails the test instead of skipping it, so the criteria cannot pass vacuously.
 */
export function sandboxOrSkip(
  active: boolean,
  ctx: { skip(note?: string): void },
  why = 'sandbox not active',
) {
  if (active) return;
  if (process.env['KODA_REQUIRE_SANDBOX'] === '1') {
    throw new Error(`KODA_REQUIRE_SANDBOX=1 but the real sandbox cannot run here: ${why}`);
  }
  ctx.skip(why);
}
