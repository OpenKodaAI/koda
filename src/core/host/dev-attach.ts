/**
 * Dev attach (L01 §5.13): `koda-core serve --dev-attach` serves the RPC contract over a loopback
 * WebSocket to the `dev:web` browser, as `local-desktop`.
 *
 * - refused (exit 2) unless the bind address is loopback, and unless the data dir is a
 *   development directory (`Koda Dev`, or one holding `.koda-dev`) or `--i-know` is given;
 * - a random 256-bit token is written to `dev-attach.token` (0600) once the listener accepts
 *   connections (a client may wait for the file); `devAttach: true` and the
 *   listen address go into `koda.lock.json`; the token file is deleted at shutdown;
 * - an upgrade is accepted only from the configured `Origin`, while no other dev-attach socket is
 *   open, and only when its first message is the token (compared in constant time); anything
 *   else closes with 4403 and logs `devattach.refused` (no token in the log);
 * - the token is bound to the open socket and rotated when it closes.
 *
 * The first message is the token as a text frame; every later message is oRPC.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { basename, join } from 'node:path';
import { WebSocketServer, type RawData, type WebSocket } from 'ws';
import {
  ownListener,
  type CancelTimer,
  type Clock,
  type DataDirLayout,
  type Logger,
  type ServeOptions,
} from '../kernel';

/** Close code of every refused dev-attach socket. */
export const DEV_ATTACH_REFUSED = 4403;
/** A socket that has not sent the token by then is refused. */
export const DEV_ATTACH_AUTH_MS = 10_000;
export const DEV_MARKER_FILE = '.koda-dev';

const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);

export function isLoopbackHost(host: string): boolean {
  return LOOPBACK.has(host.toLowerCase()) || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

export function isDevDataDir(dataDir: string, exists: (path: string) => boolean = existsSync) {
  return basename(dataDir) === 'Koda Dev' || exists(join(dataDir, DEV_MARKER_FILE));
}

export type DevAttachCheck = { ok: true; warning?: 'i-know' } | { ok: false; reason: string };

/** The refusal rules checked before the Core opens. */
export function checkDevAttach(
  serve: Pick<ServeOptions, 'listen' | 'iKnow'>,
  dataDir: string,
  exists?: (path: string) => boolean,
): DevAttachCheck {
  if (!isLoopbackHost(serve.listen.host)) return { ok: false, reason: 'not-loopback' };
  if (isDevDataDir(dataDir, exists)) return { ok: true };
  return serve.iKnow ? { ok: true, warning: 'i-know' } : { ok: false, reason: 'not-dev-data-dir' };
}

/** Constant-time comparison of a presented token with the current one. */
export function tokenMatches(presented: string, expected: string): boolean {
  const a = Buffer.from(presented, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) {
    // Keep the timing independent of where the strings differ.
    timingSafeEqual(b, b);
    return false;
  }
  return timingSafeEqual(a, b);
}

export interface DevAttachDeps {
  attach(ws: WebSocket, context: { principal: 'local-desktop'; clientId: string }): void;
  layout: DataDirLayout;
  serve: ServeOptions;
  clock: Clock;
  logger: Logger;
  /** Defaults to 32 bytes from `crypto.randomBytes`. */
  randomToken?: () => string;
}

export interface DevAttachServer {
  readonly port: number;
  /** Closes the listener and every socket, deletes the token file. */
  close(): Promise<void>;
}

/**
 * Writes the token file in one step (temp file, then rename), so a reader never sees a partial
 * token. The file is the readiness signal of `--dev-attach`: it appears only once the listener
 * accepts connections.
 */
function writeToken(layout: DataDirLayout, token: string): void {
  const temp = `${layout.devAttachToken}.tmp`;
  writeFileSync(temp, token, { mode: 0o600 });
  renameSync(temp, layout.devAttachToken);
}

/** Adds `listen` and `devAttach` to the informational lock file (L01 §2). */
function markLockInfo(layout: DataDirLayout, listen: ServeOptions['listen']): void {
  try {
    const info = JSON.parse(readFileSync(layout.lockInfo, 'utf8')) as Record<string, unknown>;
    writeFileSync(layout.lockInfo, JSON.stringify({ ...info, listen, devAttach: true }), {
      mode: 0o600,
    });
  } catch {
    // The lock file is informational; the OS lock is the real one.
  }
}

export async function startDevAttach(deps: DevAttachDeps): Promise<DevAttachServer> {
  const { layout, serve, logger, clock } = deps;
  const mint = deps.randomToken ?? (() => randomBytes(32).toString('hex'));
  let token = mint();
  let active: WebSocket | undefined;
  let shutDown = false;
  let next = 1;

  const refuse = (ws: WebSocket, reason: string): void => {
    logger.warn('devattach.refused', { reason });
    ws.close(DEV_ATTACH_REFUSED, 'refused');
  };

  const wss = ownListener(
    new WebSocketServer({ host: serve.listen.host, port: serve.listen.port }),
  );
  await new Promise<void>((resolve, reject) => {
    wss.once('listening', resolve);
    wss.once('error', reject);
  });

  wss.on('connection', (ws: WebSocket, request: IncomingMessage) => {
    if (request.headers.origin !== serve.devOrigin) return refuse(ws, 'origin');
    if (active) return refuse(ws, 'second-connection');
    active = ws;
    let cancelAuth: CancelTimer | undefined = clock.setTimer(DEV_ATTACH_AUTH_MS, () => {
      cancelAuth = undefined;
      refuse(ws, 'no-token');
    });
    let attached = false;
    ws.once('message', (data: RawData, isBinary: boolean) => {
      cancelAuth?.();
      const presented = isBinary ? '' : rawText(data);
      if (!tokenMatches(presented, token)) return refuse(ws, 'token');
      attached = true;
      const clientId = `dev-attach-${next++}`;
      deps.attach(ws, { principal: 'local-desktop', clientId });
      logger.info('devattach.connected', { clientId });
    });
    ws.once('close', () => {
      cancelAuth?.();
      if (active !== ws) return;
      active = undefined;
      if (!attached || shutDown) return;
      // The token was bound to this socket: the next one needs a fresh token.
      token = mint();
      writeToken(layout, token);
    });
  });

  writeToken(layout, token);
  const address = wss.address();
  const port = address !== null && typeof address === 'object' ? address.port : serve.listen.port;
  const listen = { host: serve.listen.host, port };
  markLockInfo(layout, listen);
  logger.info('devattach.listening', listen);

  return {
    port,
    close() {
      shutDown = true;
      for (const client of wss.clients) client.terminate();
      rmSync(layout.devAttachToken, { force: true });
      return new Promise((resolve) => wss.close(() => resolve()));
    },
  };
}

function rawText(data: RawData): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8');
  return data.toString('utf8');
}
