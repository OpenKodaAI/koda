import * as z from 'zod';
import { McpRegistryEntrySchema } from '@koda/contracts/entities/mcp';
import { KodaError, type Clock } from '../../kernel';
import type { Db } from '../../db';
import type { ConnectionTransport } from '../../provider-net';

const item = McpRegistryEntrySchema.extend({
  packages: z
    .array(
      McpRegistryEntrySchema.shape.packages.element
        .extend({
          transport: z.union([z.string(), z.object({ type: z.string() }).transform((v) => v.type)]),
        })
        .strip(),
    )
    .default([]),
  remotes: z.array(McpRegistryEntrySchema.shape.remotes.element.strip()).default([]),
}).strip();
const response = z.object({
  servers: z.array(z.object({ server: item })).max(30),
  metadata: z.object({ nextCursor: z.string().min(1).max(512).optional() }).optional(),
});
const cached = z.strictObject({
  items: z.array(McpRegistryEntrySchema).max(30),
  nextCursor: z.string().min(1).max(512).nullable(),
});
type Deps = { db: Db; clock: Clock; transport: ConnectionTransport };
type Search = { query: string; cursor?: string | undefined };
const dayMs = 86_400_000;

function readPage(d: Deps, query: string, cursor: string) {
  const page = d.db.conn
    .prepare<[string, string], { payload_json: string; fetched_at: number }>(
      'SELECT payload_json, fetched_at FROM mcp_registry_cache WHERE server_name=? AND version=?',
    )
    .get(query, cursor);
  if (!page) return;
  const ageMs = Math.max(0, d.clock.now() - page.fetched_at);
  const parsed = cached.safeParse(JSON.parse(page.payload_json));
  if (parsed.success) return { ...parsed.data, ageMs };
}

async function fetchPage(d: Deps, query: string, cursor: string, signal: AbortSignal) {
  try {
    const url = new URL('https://registry.modelcontextprotocol.io/v0.1/servers');
    url.search = new URLSearchParams({ search: query, cursor, limit: '30' }).toString();
    const result = await d.transport.send(new Request(url, { redirect: 'manual', signal }), {
      kind: 'registry',
    });
    if (!result.ok) throw new KodaError('mcp.registry_unreachable');
    const parsed = response.parse(await result.json());
    const rows = {
      items: parsed.servers.map((s) => s.server),
      nextCursor: parsed.metadata?.nextCursor ?? null,
    };
    signal.throwIfAborted();
    d.db.write((tx) =>
      tx.conn
        .prepare('INSERT OR REPLACE INTO mcp_registry_cache VALUES(?,?,?,?)')
        .run(query, cursor, JSON.stringify(rows), d.clock.now()),
    );
    return { ...rows, ageMs: 0 };
  } catch {
    if (signal.aborted) throw new KodaError('rpc.cancelled');
    throw new KodaError('mcp.registry_unreachable');
  }
}

export function createRegistry(d: Deps) {
  const pending = new Set<Promise<unknown>>();
  const refreshing = new Set<string>();

  async function searchRegistry({ query, cursor = '' }: Search, signal: AbortSignal) {
    if (signal.aborted) throw new KodaError('rpc.cancelled');
    const page = readPage(d, query, cursor);
    const key = JSON.stringify([query, cursor]);
    if (page && (page.ageMs < dayMs || refreshing.has(key))) return page;
    const request = fetchPage(d, query, cursor, signal);
    pending.add(request);
    if (page) {
      refreshing.add(key);
      // Offline discovery keeps the last valid page until a later search can replace it.
      void request
        .catch(() => {})
        .finally(() => {
          refreshing.delete(key);
          pending.delete(request);
        });
      return page;
    }
    try {
      return await request;
    } finally {
      pending.delete(request);
    }
  }
  return { searchRegistry, drain: () => Promise.allSettled(pending) };
}
