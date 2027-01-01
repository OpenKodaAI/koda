import type {
  HookRequest,
  HookResponse,
  HookRoute,
  ListenLoopback,
  ListenerRoutes,
  ListenerSettings,
  LoopbackServer,
  RelayedRoutes,
} from './ports';

/** The one loopback server of incoming webhooks and where it is reached (L18 §5.5, §6). */

const LIMITS = { headerBytes: 16 * 1024, requestMs: 10_000, connections: 64 } as const;
/** The configured port and the ten after it. */
const PORT_TRIES = 11;
const NOT_FOUND: HookResponse = { status: 404 };

export interface ListenerDeps {
  listen: ListenLoopback;
  settings: ListenerSettings;
  /** Told once for each new failure, not at every retry. */
  failed(failure: { code: 'port_in_use' | 'port_moved'; port: number }): void;
}

export function createListener({
  listen,
  settings,
  failed,
}: ListenerDeps): ListenerRoutes & RelayedRoutes {
  const routes = new Map<
    string,
    { route: HookRoute; needed: () => boolean } & NonNullable<Parameters<ListenerRoutes['add']>[3]>
  >();
  const announced = new Set<() => void>();
  let server: LoopbackServer | null = null;
  /** The configured port the server was opened for. */
  let wanted: number | null = null;
  let reported: string | null = null;
  let closed = false;
  let queue: Promise<void> = Promise.resolve();

  async function handle(request: HookRequest): Promise<HookResponse> {
    // No webhook sender is a web page. Refused before anything is counted (R4134).
    const { origin, upgrade } = request.headers;
    if (origin !== undefined || !['', 'h2c'].includes(upgrade?.trim().toLowerCase() ?? ''))
      return NOT_FOUND;
    if (request.method !== 'POST' && request.method !== 'GET') return NOT_FOUND;
    const path = request.path.split('?', 1)[0] ?? '';
    for (const [prefix, { route, ask }] of routes) {
      const answer = request.method === 'POST' ? route : ask;
      const token = path.startsWith(prefix) ? path.slice(prefix.length) : '';
      if (answer && /^[A-Za-z0-9_-]{16,128}$/.test(token)) return answer(token, request);
    }
    return NOT_FOUND;
  }

  async function open(port: number): Promise<LoopbackServer | null> {
    for (let i = 0; i < PORT_TRIES && port + i <= 65_535; i += 1) {
      const next = await listen(port + i, handle, LIMITS);
      if (next) return next;
    }
    return null;
  }

  async function stop(): Promise<void> {
    const old = server;
    server = null;
    await old?.close();
  }

  function report(port: number): void {
    const moved = server !== null && server.port !== port && settings.baseUrl() !== null;
    const code = !server ? 'port_in_use' : moved ? 'port_moved' : null;
    const key = code && `${code}:${port}`;
    if (code && key !== reported) failed({ code, port });
    reported = key;
  }

  async function run(): Promise<void> {
    const port = settings.port();
    if (closed || port === null || ![...routes.values()].some(({ needed }) => needed())) {
      reported = null;
      return stop();
    }
    if (server && wanted !== port) await stop();
    if (server && server.port !== port) {
      // The configured port may be free again. The old one stays until the new one is bound.
      const home = await listen(port, handle, LIMITS);
      if (home) {
        await stop();
        server = home;
      }
    }
    server ??= await open(port);
    wanted = port;
    report(port);
  }

  return {
    add(prefix, route, needed, more) {
      routes.set(prefix, { route, needed, ...more });
    },
    announce() {
      for (const listener of announced) listener();
    },
    onAnnounced(listener) {
      announced.add(listener);
      return () => void announced.delete(listener);
    },
    paths: () =>
      [...routes].flatMap(([prefix, { tokens }]) =>
        (tokens?.() ?? []).map((token) => `${prefix.slice(1)}${token}`),
      ),
    async receive({ path, headers, body }) {
      if (closed) return 503;
      const answer = await handle({
        method: 'POST',
        path: `/${path}`,
        headers,
        read: (limit) => Promise.resolve(body.length > limit ? null : body),
      });
      return answer.status;
    },
    sync() {
      for (const listener of announced) listener();
      // One failure is no reason to give up: the next change tries again.
      queue = queue.then(run, run);
      return queue;
    },
    address() {
      const port = settings.port() ?? 0;
      const base = settings.baseUrl();
      // A tunnel still points at the configured port when another one is in use.
      if (base !== null && (server === null || server.port === port))
        return { base: base.replace(/\/+$/, ''), reachability: 'tunnel' };
      const relayed = settings.relayBase?.() ?? null;
      if (relayed !== null) return { base: relayed, reachability: 'relay' };
      return { base: `http://127.0.0.1:${server?.port ?? port}`, reachability: 'local' };
    },
    async post(path, headers, body) {
      return server ? server.post(path, headers, body) : 503;
    },
    async close() {
      closed = true;
      await queue.catch(() => undefined);
      await stop();
    },
  };
}
