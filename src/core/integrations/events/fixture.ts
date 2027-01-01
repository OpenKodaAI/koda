import { FakeClock } from '../../kernel';
import type { ConnectionPolicy } from '../../provider-net';
import type { VendorEvent } from '../../work/intake';
import { accountSources } from './index';
import type { AccountEventDeps } from './ports';

/** The account sources over a vendor that a test writes. No socket is opened. */

export const NOW = Date.parse('2026-03-02T10:00:00.000Z');
export const at = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();
export const TOKEN = 'synthetic-token';

type Reply = Response | object | Promise<Response | object>;

export function eventFixture(source: string, vendor: (request: Request, url: URL) => Reply) {
  const clock = new FakeClock(NOW);
  const requests: { url: URL; request: Request; policy: ConnectionPolicy }[] = [];
  const actors = new Map<string, string>();
  const rejected: string[] = [];
  const state = { api: true, secret: TOKEN, origins: [] as string[] };
  const hidden: string[] = [];
  const deps: AccountEventDeps = {
    clock,
    transport: {
      async send(request, policy) {
        const url = new URL(request.url);
        requests.push({ url, request, policy });
        const reply = await vendor(request, url);
        if (reply instanceof Response) return reply;
        return Response.json(reply, { headers: { date: new Date(clock.now()).toUTCString() } });
      },
    },
    credentials: {
      hasApi: () => state.api,
      api: () => state.secret,
      apiOrigins: () => state.origins,
      hide: (_id, values) => void hidden.push(...values),
      account: () => Promise.resolve(TOKEN),
    },
    actors: {
      get: (id) => actors.get(id) ?? null,
      set: (id, actor) => void actors.set(id, actor),
    },
    rejected: (id) => void rejected.push(id),
  };
  const sources = accountSources(deps);
  const definition = sources.find((known) => known.source === source);
  const adapter = definition?.adapter;
  if (!definition || !adapter) throw new Error(`no source ${source}`);
  const { signal } = new AbortController();
  const [resource = ''] = definition.resources?.('acc_1', '', null) ?? [];
  return {
    deps,
    hidden,
    clock,
    requests,
    actors,
    rejected,
    state,
    definition,
    sources,
    adapter,
    signal,
    poll: (
      cursor: string | null,
      {
        events = [],
        queries = [],
        on = resource,
      }: { events?: string[]; queries?: string[]; on?: string } = {},
    ) =>
      adapter.poll({ source, accountId: 'acc_1', resource: on }, cursor, signal, {
        events: new Set(events),
        queries,
      }),
    ingest: (body: unknown, cursor: string | null = null, on = resource) =>
      adapter.ingest(
        { source, accountId: 'acc_1', resource: on },
        { id: 'd1', headers: {}, body, cursor },
        signal,
      ),
  };
}

export const told = (events: readonly VendorEvent[]) =>
  events.flatMap((event) => (event.kind === 'occurrence' ? [event.event] : []));
