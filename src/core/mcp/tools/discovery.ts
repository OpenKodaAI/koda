import type { Client, Tool } from '@modelcontextprotocol/client';
import type { ConnectionCaller } from '@koda/contracts/rpc/connection-service';
import type { SecretRedactor } from '../../secrets';
import { KodaError, type Clock, type CancelTimer } from '../../kernel';
import type { McpPeer, McpServerPolicy, McpLauncher } from '../ports';
import type { Request } from '../protocol/requests';
import { catalogue } from './definition';
import { stale } from './plan';
import type { createReviews } from './review';

type Reader = Pick<SecretRedactor, 'containsSecret'>;
type Lease = Awaited<ReturnType<McpLauncher['acquire']>>;
type Stop = Pick<McpLauncher, 'acquire' | 'invalidate'>;
type Reviews = Pick<ReturnType<typeof createReviews>, 'observe' | 'enable'>;
interface DiscoveryDeps {
  clock: Clock;
  redactor: Reader;
  launcher(): Stop;
  reviews: Reviews;
  request: Request;
}
const PREVIEW_MS = 10 * 60_000;
const REFRESH_MS = 30 * 60_000;
const MAX_LIST_BYTES = 32 * 1024 * 1024;
const MAX_LIST_PAGES = 1024;
export async function collectPages<T>(
  page: (cursor?: string) => Promise<{ items: T[]; nextCursor?: string | undefined }>,
  redactor: Reader,
) {
  const all: T[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  let bytes = 0;
  do {
    const { items, nextCursor } = await page(cursor);
    const text = JSON.stringify(items);
    bytes += Buffer.byteLength(text, 'utf8');
    if (bytes > MAX_LIST_BYTES) throw new KodaError('mcp.resource_too_large');
    if (redactor.containsSecret(text)) throw new KodaError('mcp.invalid_config');
    for (const item of items) all.push(item);
    if (nextCursor === undefined) break;
    if (!nextCursor || seen.has(nextCursor) || seen.size >= MAX_LIST_PAGES - 1)
      throw new KodaError('mcp.invalid_config');
    cursor = nextCursor;
    seen.add(cursor);
  } while (cursor !== undefined);
  return all;
}
export async function collectTools(client: Client, redactor: Reader, signal?: AbortSignal) {
  if (!client.getServerCapabilities()?.tools) return [];
  return collectPages<Tool>(async (cursor) => {
    const result = await client.listTools(cursor ? { cursor } : undefined, {
      cacheMode: 'bypass',
      timeout: 15_000,
      ...(signal ? { signal } : {}),
    });
    return { items: result.tools, nextCursor: result.nextCursor };
  }, redactor);
}

interface Slot {
  peer: McpPeer;
  policy: McpServerPolicy;
  lease?: Lease;
  clientId?: string;
  hash?: string;
  cancel?: CancelTimer;
  ready: boolean;
  revision: number;
  updating?: Promise<void>;
}
export function createDiscovery(d: DiscoveryDeps) {
  const slots = new Map<string, Slot>();
  const generation = new Map<string, number>();
  let closed = false;
  const read = (peer: McpPeer, signal?: AbortSignal) =>
    d.request(peer.client, (c, active) => collectTools(c, d.redactor, active), {
      signal,
      timeout: 15_000,
    });
  function clear(id: string) {
    generation.set(id, (generation.get(id) ?? 0) + 1);
    const s = slots.get(id);
    slots.delete(id);
    s?.cancel?.();
    s?.lease?.release();
  }
  function live(s: Slot) {
    return !closed && slots.get(s.policy.serverId) === s;
  }
  function schedule(s: Slot) {
    s.cancel?.();
    s.cancel = d.clock.setTimer(REFRESH_MS, () => {
      if (live(s)) changed(s.policy, s.peer.client);
    });
  }
  async function observe(s: Slot, preview: boolean, signal?: AbortSignal) {
    const n = s.revision;
    const raw = await read(s.peer, signal);
    const current = () => live(s) && s.revision === n && !signal?.aborted;
    if (!current()) stale();
    return d.reviews.observe(s.policy.serverId, s.policy.configHash, raw, preview, current);
  }
  async function refresh(s: Slot) {
    while (live(s)) {
      const n = s.revision;
      try {
        await observe(s, false);
      } catch (err) {
        if (!live(s)) return;
        if (n !== s.revision) continue;
        throw err;
      }
      if (live(s) && n === s.revision) {
        s.ready = true;
        schedule(s);
        return;
      }
    }
  }
  function update(s: Slot) {
    const job = refresh(s).finally(() => {
      if (s.updating === job) delete s.updating;
    });
    s.updating = job;
    return job;
  }
  function changed(policy: McpServerPolicy, client: Client) {
    const id = policy.serverId;
    const s = slots.get(id);
    if (!s || s.peer.client !== client) return;
    if (s.lease) {
      clear(id);
      return;
    }
    s.ready = false;
    s.revision++;
    if (!s.updating)
      void update(s)
        .catch(async () => {
          if (live(s)) await d.launcher().invalidate(id);
        })
        .catch(() => {});
  }
  async function onReady(peer: McpPeer, policy: McpServerPolicy) {
    if (closed) throw new KodaError('mcp.not_running');
    clear(policy.serverId);
    const s = { peer, policy, revision: 0, ready: false };
    slots.set(policy.serverId, s);
    await update(s);
  }
  async function preview(id: string, caller: ConnectionCaller) {
    if (closed) stale();
    const token = generation.get(id) ?? 0;
    const lease = await d.launcher().acquire(id, 'preview', caller.signal);
    if (closed || token !== (generation.get(id) ?? 0) || caller.signal?.aborted) {
      lease.release();
      stale();
    }
    clear(id);
    const { peer, policy } = lease;
    const s: Slot = { peer, policy, lease, clientId: caller.clientId, ready: false, revision: 0 };
    slots.set(id, s);
    s.cancel = d.clock.setTimer(PREVIEW_MS, () => {
      if (live(s)) clear(id);
    });
    try {
      const view = await observe(s, true, caller.signal);
      if (!live(s)) stale();
      s.hash = view.toolsHash;
      return view;
    } catch (err) {
      if (live(s)) clear(id);
      throw err;
    }
  }
  async function enable(
    id: string,
    enabled: boolean,
    hash: string | undefined,
    caller: ConnectionCaller,
  ) {
    if (!enabled) {
      const view = await d.reviews.enable(id, false, undefined, caller.principal);
      clear(id);
      await d.launcher().invalidate(id);
      return view;
    }
    const s = slots.get(id);
    if (!s?.lease || s.clientId !== caller.clientId || !hash || s.hash !== hash) stale();
    const view = await d.reviews.enable(
      id,
      true,
      hash,
      caller.principal,
      () => live(s) && !!s.lease && !caller.signal?.aborted,
    );
    if (!live(s) || !s.lease) stale();
    s.lease.release();
    delete s.lease;
    delete s.clientId;
    delete s.hash;
    s.ready = true;
    schedule(s);
    return view;
  }
  return {
    preview,
    enable,
    onReady,
    changed,
    onInvalidate: clear,
    async listDraftTools(peer: McpPeer, signal: AbortSignal) {
      const tools = await read(peer, signal);
      return catalogue(tools, { prefix: 'draft', transport: 'http' }).items.map(({ tool }) => ({
        name: tool.name,
        description: tool.description ?? '',
      }));
    },
    current(policy: McpServerPolicy, client: Client) {
      const s = slots.get(policy.serverId);
      return !!s?.ready && s.policy.configHash === policy.configHash && s.peer.client === client;
    },
    closed(policy: McpServerPolicy, client: Client) {
      if (slots.get(policy.serverId)?.peer.client === client) clear(policy.serverId);
    },
    cancelClient(clientId: string) {
      for (const [id, s] of slots) if (s.clientId === clientId) clear(id);
    },
    close() {
      closed = true;
      for (const id of slots.keys()) clear(id);
      generation.clear();
    },
  };
}
