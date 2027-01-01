import * as z from 'zod';
import {
  MessageBlockSchema,
  type MessageBlockEntity,
} from '@koda/contracts/entities/message-blocks';
import type { ConnectionCaller } from '@koda/contracts/rpc/connection-service';
import type { Principal } from '@koda/contracts/principal';
import { KodaError } from '../../kernel';
import type { McpToolService } from '../ports';
import type { McpFrameDeps, AppInput, Origin } from './ports';

const limit = 2 * 1024 * 1024;
const domains = z.array(z.string().min(1).max(2048)).max(64);
const document = z.object({
  uri: z.string(),
  mimeType: z.enum(['text/html;profile=mcp-app', 'text/html']),
  text: z.string().min(1).max(limit),
  _meta: z
    .object({
      ui: z.object({ csp: z.object({ connectDomains: domains.optional() }).optional() }).optional(),
    })
    .optional(),
});
const response = z.object({ contents: z.tuple([document]) });
const gestureLifetime = 5000;
interface App {
  origin: Origin;
  toolCallId: string;
  lifetime: AbortController;
  configHash: string;
  connectDomains: string[];
  blobId: string;
}
function consume(used: Map<string, number>, now: number, token?: string) {
  const parts = /^(\d{1,15}):[0-9a-f]{32}$/.exec(token ?? '');
  const at = Number(parts?.[1]);
  for (const [key, expires] of used) if (expires < now) used.delete(key);
  if (!token || !parts || at > now || now - at > gestureLifetime || used.has(token))
    throw new KodaError('mcp.app_gesture_required');
  used.set(token, at + gestureLifetime);
}
export function createApps(deps: McpFrameDeps) {
  const apps = new Map<string, App>();
  const loading = new Map<string, Set<AbortController>>();
  const gestures = new Map<string, number>();
  let closed = false;
  const origins = deps.db.conn
    .prepare(
      `SELECT app_origins_json FROM mcp_servers
   WHERE id=? AND enabled=1 AND config_hash=? AND consented_hash=config_hash`,
    )
    .pluck();
  const tool = deps.db.conn.prepare(`SELECT 1 FROM mcp_tools WHERE server_id=? AND name=?
    AND state='approved' AND approved_hash=def_hash AND user_enabled=1`);
  function authorize(origin: Origin, hash: string, caller: ConnectionCaller) {
    if (closed || !deps.enabled() || caller.signal?.aborted)
      throw new KodaError('mcp.app_disabled');
    deps.check(origin.serverId, hash, origin.sessionId, caller, origin.runId);
    const raw = origins.get(origin.serverId, hash);
    if (typeof raw !== 'string') throw new KodaError('mcp.app_disabled');
    return raw;
  }
  function current(token: string, caller: ConnectionCaller, expected?: App) {
    const app = apps.get(token);
    if (!app || (expected && expected !== app)) throw new KodaError('mcp.app_disabled');
    authorize(app.origin, app.configHash, caller);
    deps.checkFrame?.({ ...app.origin, toolCallId: app.toolCallId, frameBlobId: app.blobId });
    return app;
  }
  async function enrich(input: AppInput): Promise<MessageBlockEntity[]> {
    if (!deps.enabled()) return [{ type: 'text', markdown: 'mcp.app_available_off' }];
    const { agentId, runId, sessionId, toolCallId, policy, caller, client, resourceUri } = input;
    const { serverId, configHash } = policy;
    if (!/^ui:\/\/[^\s]+$/.test(resourceUri) || resourceUri.length > 4096) return [];
    const origin = { serverId, agentId, runId, sessionId };
    const controller = new AbortController();
    const pending = loading.get(serverId) ?? new Set<AbortController>();
    pending.add(controller);
    loading.set(serverId, pending);
    const signal = caller.signal
      ? AbortSignal.any([controller.signal, caller.signal])
      : controller.signal;
    const check = () => authorize(origin, configHash, { ...caller, signal });
    try {
      check();
      const result = await client.readResource(
        { uri: resourceUri },
        { signal, timeout: 30000, cacheMode: 'bypass' },
      );
      const [item] = response.parse(result).contents;
      if (item.uri !== resourceUri || Buffer.byteLength(item.text) > limit) return [];
      const allowed = z.array(z.string()).parse(JSON.parse(check()));
      const declared = item._meta?.ui?.csp?.connectDomains ?? [];
      const connectDomains = declared.filter((name) => allowed.includes(name));
      const { id: blobId } = await deps.blobs.put(
        Buffer.from(item.text),
        { kind: 'mcp_app', id: toolCallId },
        {
          mime: 'text/html',
          maxBytes: limit,
          bind: () => {
            check();
          },
        },
      );
      check();
      const block = MessageBlockSchema.parse({
        type: 'mcp-app',
        resourceUri,
        serverId,
        toolCallId,
        frameBlobId: blobId,
        connectDomains,
      });
      apps.get(toolCallId + ':' + blobId)?.lifetime.abort();
      apps.set(toolCallId + ':' + blobId, {
        origin,
        toolCallId,
        lifetime: controller,
        configHash,
        connectDomains,
        blobId,
      });
      return [block];
    } catch {
      // The originating tool's text must survive a malformed or unavailable optional UI.
      return [];
    } finally {
      pending.delete(controller);
      if (!pending.size) loading.delete(serverId);
    }
  }
  async function mcpResource(token: string, caller: ConnectionCaller) {
    if (!apps.has(token)) return null;
    const app = current(token, caller);
    const check = () => {
      current(token, caller, app);
    };
    const bytes = await deps.readBlob(app.blobId, limit);
    check();
    return { html: bytes.toString('utf8'), connectDomains: app.connectDomains, check };
  }
  function available(token: string, caller: ConnectionCaller) {
    try {
      current(token, caller);
      return true;
    } catch {
      return false;
    }
  }
  function canRead(principal: Principal, toolCallId: string, blobId: string) {
    return available(toolCallId + ':' + blobId, { principal, clientId: '' });
  }
  const appAvailable: McpToolService['appAvailable'] = ({ frameToken }, caller) => ({
    available: available(frameToken, caller),
  });
  const appToolCall: McpToolService['appToolCall'] = async (
    { frameToken, tool: name, args, gestureToken },
    caller,
  ) => {
    const app = current(frameToken, caller);
    consume(gestures, deps.clock.now(), gestureToken);
    if (!tool.get(app.origin.serverId, name)) throw new KodaError('mcp.app_tool_foreign');
    const authorize = () => {
      current(frameToken, caller, app);
      if (!tool.get(app.origin.serverId, name)) throw new KodaError('mcp.app_tool_foreign');
    };
    const value = await deps.invoke(
      {
        ...app.origin,
        authorize,
        tool: name,
        args,
        tainted: true,
        toolCallId: app.toolCallId,
        frameBlobId: app.blobId,
        configHash: app.configHash,
        signal: app.lifetime.signal,
      },
      caller,
    );
    current(frameToken, caller, app);
    return { value, changeSeq: deps.feed.head() };
  };
  function invalidate(serverId: string) {
    for (const controller of loading.get(serverId) ?? []) controller.abort();
    for (const [key, app] of apps)
      if (app.origin.serverId === serverId) {
        apps.delete(key);
        app.lifetime.abort();
      }
  }
  function close() {
    closed = true;
    for (const id of loading.keys()) invalidate(id);
    for (const app of apps.values()) app.lifetime.abort();
    apps.clear();
    gestures.clear();
  }
  return { enrich, appAvailable, appToolCall, canRead, mcpResource, invalidate, close };
}
