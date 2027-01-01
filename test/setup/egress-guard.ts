import net from 'node:net';

/**
 * Egress guard (L28 §5.3, AC 19; M2 breakdown §2.6): a setup file of the `node` and `contract`
 * Vitest projects. Any socket to an address that is not loopback (or a local IPC path) fails with
 * `EGRESS_BLOCKED` before a packet leaves, so a test that forgets the fake provider server or the
 * fake model cannot reach a real vendor. The opt-in `smoke` project runs without it.
 */

export const EGRESS_BLOCKED = 'EGRESS_BLOCKED';

const LOOPBACK = /^(localhost|127(?:\.\d{1,3}){3}|::1|\[::1\]|::ffff:127(?:\.\d{1,3}){3})$/i;

/** True for a host a test may connect to. */
export function isLoopbackHost(host: string | undefined): boolean {
  return host === undefined || host === '' || LOOPBACK.test(host);
}

interface ConnectTarget {
  host?: string | undefined;
  path?: string | undefined;
}

function targetOf(args: unknown[]): ConnectTarget {
  const [first, second] = args;
  // connect(options[, listener]); the normalised form some callers pass is [options, cb].
  const options = Array.isArray(first) ? (first[0] as unknown) : first;
  if (typeof options === 'object' && options !== null) {
    const o = options as { host?: unknown; path?: unknown };
    return {
      host: typeof o.host === 'string' ? o.host : undefined,
      path: typeof o.path === 'string' ? o.path : undefined,
    };
  }
  if (typeof options === 'string' && Number.isNaN(Number(options))) return { path: options };
  return { host: typeof second === 'string' ? second : undefined };
}

const attempts: string[] = [];

/** The non-loopback hosts tests tried to reach since the last `clearEgressAttempts()`. */
export function egressAttempts(): readonly string[] {
  return [...attempts];
}

export function clearEgressAttempts(): void {
  attempts.length = 0;
}

const original = net.Socket.prototype.connect;

function guardedConnect(this: net.Socket, ...args: unknown[]): net.Socket {
  const target = targetOf(args);
  if (target.path === undefined && !isLoopbackHost(target.host)) {
    attempts.push(String(target.host));
    const error = Object.assign(new Error(`egress blocked in tests: ${String(target.host)}`), {
      code: EGRESS_BLOCKED,
    });
    process.nextTick(() => this.destroy(error));
    return this;
  }
  return (original as (...a: unknown[]) => net.Socket).apply(this, args);
}

net.Socket.prototype.connect = guardedConnect as typeof net.Socket.prototype.connect;
