import { representation } from './representations';
import { Receipts } from './receipts';
import * as z from 'zod';
import { KodaError } from '../kernel';
import { neverSent } from '../provider-net';
import { bytes, digest, fail, json, parse, route, row, scope, text, type Row } from './protocol';
import type { ForgeTarget } from './ports';
import type { Pool } from './quota';

const cached = z.object({
  payload_json: z.string(),
  etag: z.string().nullable(),
  last_modified: z.string().nullable(),
});
const page = z.object({
  data: z.unknown(),
  link: z.string().nullable(),
  next: z.string().nullable(),
  location: z.string().optional(),
  status: z.number(),
});
type Page = z.infer<typeof page>;
type Call = {
  method?: string;
  body?: unknown;
  raw?: boolean;
  location?: boolean;
  query?: boolean;
  stale?: boolean;
};
export interface AgentGuard {
  check(): void;
  refresh(c: Client): Promise<void>;
  checkout(): Promise<void>;
}
export class Client {
  readonly signal: AbortSignal;
  readonly t: ForgeTarget;
  readonly root: ReturnType<typeof route>;
  readonly d;
  readonly receipts: Receipts;
  stale: string | undefined;
  lastStatus: number | null = null;
  remaining: number | null = null;
  connectTimedOut = false;
  constructor(
    readonly pool: Pool,
    repoId: string,
    signal?: AbortSignal,
    private tree?: string,
    readonly agent?: AgentGuard,
  ) {
    this.d = pool.deps;
    this.signal = AbortSignal.any([pool.closed.signal, ...(signal ? [signal] : [])]);
    this.t = { ...(this.d.resolve(repoId, tree) ?? fail('forge.unavailable')) };
    if (this.t.repoId !== repoId || this.t.expired) fail('integrations.account_expired');
    this.root = route(this.t);
    this.receipts = new Receipts(this.d, this.t);
  }
  beginPoll() {
    this.stale = undefined;
    this.lastStatus = null;
    this.remaining = null;
    this.connectTimedOut = false;
  }
  get gh() {
    return this.t.provider === 'github';
  }
  get gl() {
    return this.t.provider === 'gitlab';
  }
  get bb() {
    return this.t.provider === 'bitbucket';
  }
  get pulls() {
    return this.gh ? '/pulls' : this.gl ? '/merge_requests' : '/pullrequests';
  }
  check() {
    if (this.signal.aborted) fail('rpc.cancelled');
    this.agent?.check();
    const current = this.d.resolve(this.t.repoId, this.tree);
    if (!current || current.expired || scope(current) !== scope(this.t))
      fail('integrations.account_expired');
  }
  path(url: string, expected: string) {
    if (!URL.canParse(url, this.root.origin)) fail('integrations.host_not_allowed');
    const u = new URL(url, this.root.origin);
    if (
      u.origin !== this.root.origin ||
      u.username ||
      u.password ||
      u.hash ||
      u.pathname !== expected
    )
      fail('integrations.host_not_allowed');
    return u;
  }
  async get(path: string, call: Call = {}) {
    return (await this.request(path, call)).data;
  }
  async write(path: string, body?: unknown, method = 'POST') {
    return this.get(path, { method, body });
  }
  async graph(query: string, variables: Row) {
    const data = row(
      await this.get('@graphql', {
        method: 'POST',
        body: { query, variables },
        query: query.startsWith('query'),
      }),
    );
    if (data.errors) fail();
    return row(data.data);
  }
  async request(path: string, call: Call = {}): Promise<Page> {
    // The precondition may itself need the same pool. Never wait for a second slot while holding one.
    if (this.agent && call.method && !call.query) await this.agent.refresh(this);
    return this.pool.slot(this.t, this.signal, () => this.exchange(path, call));
  }
  private failureCode(error: unknown, timedOut: boolean) {
    if (timedOut) return 'net.timeout';
    if (!(error instanceof KodaError)) return 'forge.unavailable';
    this.connectTimedOut = error.code === 'net.timeout' && error.detail === 'connect';
    return error.code;
  }

  private async exchange(path: string, call: Call): Promise<Page> {
    this.check();
    const { origin, base, enterprise } = this.root;
    const api =
      path === '@graphql'
        ? enterprise
          ? '/api/graphql'
          : '/graphql'
        : path.startsWith('@')
          ? path.slice(1)
          : base + path;
    const u = this.path(origin + api, api.split('?')[0] ?? '');
    const key = 'http:' + scope(this.t) + ':' + digest(api, call.raw, 'v1');
    const cache = !call.method && !call.raw && !call.location;
    const stored = cache
      ? this.d.db.conn
          .prepare("select * from forge_objects where repo_id=? and kind='job' and key=?")
          .get(this.t.repoId, key)
      : null;
    const old = stored ? parse(cached, stored) : null;
    const previous = () => (old ? parse(page, json(old.payload_json)) : fail());
    const timeout = new AbortController();
    const stop = this.d.clock.setTimer(30000, () => timeout.abort());
    let withdraw: (() => void) | undefined;
    try {
      if (this.pool.until(this.t)) fail('rpc.rate_limited');
      const signal = AbortSignal.any([timeout.signal, this.signal]);
      const auth = await this.d.authorize(this.t, signal);
      if (this.agent && call.method && !call.query) await this.agent.checkout();
      this.check();
      if (origin !== auth.origin) fail('integrations.host_not_allowed');
      const headers = new Headers(auth.headers);
      if (old?.etag) headers.set('If-None-Match', old.etag);
      if (old?.last_modified) headers.set('If-Modified-Since', old.last_modified);
      if (call.body !== undefined) headers.set('Content-Type', 'application/json');
      if (this.gh && !enterprise) headers.set('X-GitHub-Api-Version', '2022-11-28');
      const active = AbortSignal.any([signal, auth.signal]);
      active.throwIfAborted();
      const req = new Request(u, {
        method: call.method ?? 'GET',
        headers,
        redirect: 'manual',
        signal: active,
        body: call.body === undefined ? null : JSON.stringify(call.body),
      });
      if (call.method && !call.query) withdraw = this.receipts.begin(path, call.method, call.body);
      const r = await this.d.transport.send(req, {
        kind: 'integration',
        origins: [origin],
        ...(call.location && !call.method ? { manualForgeRedirect: true as const } : {}),
        ...(enterprise ? { configuredOrigin: origin } : {}),
      });
      this.check();
      active.throwIfAborted();
      this.pool.observe(this.t, r);
      this.receipts.time.observe(r.headers.get('date'));
      this.lastStatus = r.status;
      const remaining =
        r.headers.get('x-ratelimit-remaining') ?? r.headers.get('ratelimit-remaining');
      if (remaining && /^\d{1,12}$/.test(remaining)) this.remaining = Number(remaining);
      if (r.redirected) fail('integrations.host_not_allowed');
      if (r.status === 304 && cache && old && (old.etag || old.last_modified)) return previous();
      if (call.location && [301, 302, 303, 307, 308].includes(r.status)) {
        await r.body?.cancel();
        return {
          data: auth.clean(text(r.headers.get('location'))),
          status: r.status,
          link: null,
          next: null,
        };
      }
      if (!r.ok) {
        // The provider answered with a refusal. Only a timeout (408) leaves the outcome open.
        if (r.status >= 400 && r.status < 500 && r.status !== 408) withdraw?.();
        await r.body?.cancel();
        await this.pool.denied(this.t, r.status, auth.verifyExpiry);
        if (r.status === 404) fail('forge.not_found');
        if (r.status === 409) fail('forge.head_changed');
        if (r.status === 405) fail('forge.not_mergeable');
        if (r.status === 422) fail('forge.action_unsupported');
        fail();
      }
      const b = await bytes(r, call.raw ? 10485760 : 8 * 1024 * 1024);
      this.check();
      active.throwIfAborted();
      const data = call.raw ? b : b.length ? json(b.toString('utf8')) : null;
      const result = auth.clean({
        data,
        ...(r.status === 202 && r.headers.has('location')
          ? { location: r.headers.get('location') ?? undefined }
          : {}),
        status: r.status,
        link: r.headers.get('link'),
        next: r.headers.get('x-next-page'),
      });
      if (cache) {
        const etag = auth.clean(r.headers.get('etag')),
          modified = auth.clean(r.headers.get('last-modified'));
        const payload = representation(result);
        if (payload)
          this.d.db.write(({ conn }) =>
            conn
              .prepare(
                "insert or replace into forge_objects(repo_id,kind,key,sort_at,payload_json,etag,last_modified,fetched_at) values(?,'job',?,0,?,?,?,?)",
              )
              .run(this.t.repoId, key, payload, etag, modified, this.d.clock.now()),
          );
      }
      return result;
    } catch (error) {
      if (neverSent(error)) withdraw?.();
      if (this.signal.aborted) fail('rpc.cancelled');
      const code = this.failureCode(error, timeout.signal.aborted);
      if (
        old &&
        call.stale &&
        ['forge.unavailable', 'net.timeout', 'net.unreachable', 'rpc.rate_limited'].includes(code)
      ) {
        this.stale = code;
        return previous();
      }
      fail(code);
    } finally {
      stop();
    }
  }
}
