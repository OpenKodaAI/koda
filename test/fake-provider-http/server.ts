import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { defaultRoutes } from './routes';

/**
 * The fake provider HTTP server (L28 §5.3 "Fake provider HTTP"): a loopback server answering the
 * model-list shapes of each brand, OpenAI-compatible `/models`, Ollama, LM Studio, OpenRouter's
 * `/api/v1/key`, a models.dev `api.json` and the chat endpoints the AI SDK packages call, with
 * scripted failures. It records every request (method, path, headers, body) for assertions and
 * the canary scan; the API key is expected only in the auth header of a recorded request.
 */

export interface RecordedRequest {
  method: string;
  path: string;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

/**
 * A scripted answer. `hang` never answers (the client's first-byte timeout is under test);
 * `reset` destroys the socket; `stall` sends the headers and `chunks` but never ends the body (the
 * idle timeout); `chunks` are written one by one (NDJSON or SSE streams).
 */
export type FakeReply =
  | {
      status: number;
      json?: unknown;
      text?: string;
      body?: Uint8Array;
      chunks?: readonly string[];
      stall?: boolean;
      headers?: Record<string, string>;
      /** Answers only once this settles (a server that takes a while, on the test's terms). */
      after?: Promise<unknown>;
      /** Writes the first `chunks` chunks, then the rest once `until` settles (a mid-stream pause). */
      pause?: { chunks: number; until: Promise<unknown> };
    }
  | { hang: true }
  | { reset: true };

export type FakeRoute = (request: RecordedRequest) => FakeReply | undefined;

export interface FakeProviderServer {
  /** `http://127.0.0.1:<port>`; what test builds read as `KODA_TEST_PROVIDER_BASE`. */
  url: string;
  port: number;
  requests: RecordedRequest[];
  /** Answers the next requests to `path` (no query) with `replies`, in order, before the routes. */
  script(method: string, path: string, ...replies: FakeReply[]): void;
  /** Responses whose connection is still open (a hung or stalled reply the client never closed). */
  inFlight(): number;
  close(): Promise<void>;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function contentType(reply: { json?: unknown; body?: Uint8Array; chunks?: readonly string[] }) {
  if (reply.json !== undefined) return 'application/json';
  if (reply.body !== undefined) return 'application/octet-stream';
  return 'text/plain';
}

function send(res: ServerResponse, reply: FakeReply): void {
  if ('hang' in reply) return;
  if ('reset' in reply) {
    res.socket?.destroy();
    return;
  }
  res.writeHead(reply.status, { 'content-type': contentType(reply), ...reply.headers });
  if (reply.chunks !== undefined) {
    const { chunks, pause, stall } = reply;
    const head = pause ? chunks.slice(0, pause.chunks) : chunks;
    for (const chunk of head) res.write(chunk);
    const finish = () => {
      if (pause) for (const chunk of chunks.slice(pause.chunks)) res.write(chunk);
      if (!stall) res.end();
    };
    if (pause) void pause.until.then(finish, finish);
    else finish();
    return;
  }
  const body =
    reply.body ?? (reply.json !== undefined ? JSON.stringify(reply.json) : (reply.text ?? ''));
  if (reply.stall) res.write(body);
  else res.end(body);
}

export async function startFakeProviderServer(
  routes: readonly FakeRoute[] = defaultRoutes,
): Promise<FakeProviderServer> {
  const requests: RecordedRequest[] = [];
  const scripted = new Map<string, FakeReply[]>();
  const open = new Set<ServerResponse>();

  const server = createServer((req, res) => {
    open.add(res);
    res.once('close', () => open.delete(res));
    void readBody(req).then((body) => {
      const recorded: RecordedRequest = {
        method: req.method ?? 'GET',
        path: req.url ?? '/',
        headers: { ...req.headers },
        body,
      };
      requests.push(recorded);
      const key = `${recorded.method} ${recorded.path.split('?')[0] ?? ''}`;
      const reply =
        scripted.get(key)?.shift() ??
        routes.reduce<FakeReply | undefined>(
          (found, route) => found ?? route(recorded),
          undefined,
        ) ??
        ({ status: 404, json: { error: { message: 'not found' } } } as FakeReply);
      if ('status' in reply && reply.after) void reply.after.then(() => send(res, reply));
      else send(res, reply);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    port,
    requests,
    inFlight: () => open.size,
    script(method, path, ...replies) {
      const key = `${method} ${path}`;
      scripted.set(key, [...(scripted.get(key) ?? []), ...replies]);
    },
    close() {
      for (const res of open) res.socket?.destroy();
      server.closeAllConnections();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
