/**
 * `kodaAttach()`: the dev-only Vite plugin behind `?core=attach` (L30 §5.1 rule 2, §10 #26).
 *
 * `GET /__koda/attach` answers `{ url, token }` for the dev-attach Core this dev server was started
 * for: `url` is `ws://127.0.0.1:<KODA_ATTACH_PORT>/rpc` (default 7317, the Core's default listen
 * port) and `token` is read from `<KODA_DATA_DIR>/dev-attach.token` (default `.koda-dev-data`, the
 * directory `pnpm dev:core` uses; L01 §5.13). Only same-origin requests to a loopback `Host` on the
 * dev-server port get an answer; anything else gets 403 (core#45). A Core that is not running (no
 * token file) answers 404, which the page shows as "Dev Core not available".
 *
 * `apply: 'serve'`: the plugin does not exist in `build:web`, so the token never reaches a bundle.
 */
import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join, resolve } from 'node:path';
import type { Plugin } from 'vite';

export const ATTACH_PATH = '/__koda/attach';
export const DEFAULT_ATTACH_PORT = 7317;
const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

export interface AttachConfig {
  /** Port of the dev-attach Core. */
  corePort: number;
  /** Data dir of that Core. */
  dataDir: string;
  /** Port of this dev server, the only one a `Host` header may name. */
  serverPort: number;
}

export interface AttachAnswer {
  status: 200 | 403 | 404;
  body?: { url: string; token: string };
}

function header(headers: IncomingMessage['headers'], name: string): string | undefined {
  const value = headers[name];
  return Array.isArray(value) ? value[0] : value;
}

/** Same origin, loopback `Host` on the dev-server port (L30 §5.1 rule 2). */
export function attachAllowed(headers: IncomingMessage['headers'], serverPort: number): boolean {
  if (header(headers, 'sec-fetch-site') !== 'same-origin') return false;
  const host = header(headers, 'host');
  return host !== undefined && LOOPBACK_HOSTS.some((name) => host === `${name}:${serverPort}`);
}

/** The answer to one `/__koda/attach` request; `readToken` returns undefined when there is none. */
export function attachAnswer(
  headers: IncomingMessage['headers'],
  config: AttachConfig,
  readToken: (path: string) => string | undefined,
): AttachAnswer {
  if (!attachAllowed(headers, config.serverPort)) return { status: 403 };
  const token = readToken(join(config.dataDir, 'dev-attach.token'))?.trim();
  if (!token) return { status: 404 };
  return { status: 200, body: { url: `ws://127.0.0.1:${config.corePort}/rpc`, token } };
}

function readTokenFile(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
}

/** Reads `KODA_ATTACH_PORT` and `KODA_DATA_DIR` relative to the repository `root`. */
export function attachConfigFromEnv(
  env: Record<string, string | undefined>,
  root: string,
  serverPort: number,
): AttachConfig {
  const port = Number(env['KODA_ATTACH_PORT'] ?? DEFAULT_ATTACH_PORT);
  return {
    corePort: Number.isInteger(port) && port > 0 && port < 65_536 ? port : DEFAULT_ATTACH_PORT,
    dataDir: resolve(root, env['KODA_DATA_DIR'] ?? '.koda-dev-data'),
    serverPort,
  };
}

function send(res: ServerResponse, answer: AttachAnswer): void {
  res.statusCode = answer.status;
  res.setHeader('Cache-Control', 'no-store');
  if (!answer.body) {
    res.end();
    return;
  }
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(answer.body));
}

export function kodaAttach(root: string): Plugin {
  return {
    name: 'koda-attach',
    apply: 'serve',
    // The page of a build connects to its own origin only (L03 §5.8).
    transformIndexHtml(html) {
      const { corePort } = attachConfigFromEnv(process.env, root, 0);
      return html.replace("connect-src 'self'", `connect-src 'self' ws://127.0.0.1:${corePort}`);
    },
    configureServer(server) {
      server.middlewares.use(ATTACH_PATH, (req, res) => {
        const serverPort = server.config.server.port ?? 5173;
        const config = attachConfigFromEnv(process.env, root, serverPort);
        send(res, attachAnswer(req.headers, config, readTokenFile));
      });
    },
  };
}
