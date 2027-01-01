import { Readable } from 'node:stream';
import * as z from 'zod';
import type { Client } from '@modelcontextprotocol/client';
import type { ConnectionCaller } from '@koda/contracts/rpc/connection-service';
import type { McpToolService, McpServerPolicy } from '../ports';
import { KodaError, type IdGenerator } from '../../kernel';
import { stageDownload, uploadName, FILE_BYTES, type UploadsModule } from '../../uploads';
import type { ChangeFeed } from '../../db';
import type { DispatchDeps } from './dispatch';
import { collectPages } from './discovery';

type Browser = Pick<McpToolService, 'listResources' | 'listPrompts' | 'getPrompt' | 'readResource'>;
export type ContentDeps = Pick<DispatchDeps, 'current' | 'request' | 'redactor' | 'launcher'> & {
  ids: IdGenerator;
  feed: Pick<ChangeFeed, 'head'>;
  uploads: Pick<UploadsModule, 'uploads'>;
  check(policy: McpServerPolicy, caller: ConnectionCaller, sessionId?: string): void;
};
const INLINE = 256 * 1024;
const RESPONSE = 3 * 1024 * 1024;
const LIST_MS = 15_000;
const READ_MS = 30_000;
const invalid = () => new KodaError('mcp.invalid_config');
const large = () => new KodaError('mcp.resource_too_large');
const opts = (signal: AbortSignal, timeout = LIST_MS) => ({
  signal,
  timeout,
  cacheMode: 'bypass' as const,
});
const values = z.record(z.string(), z.json());
function filename(uri: string, text: boolean) {
  const path = URL.parse(uri)?.pathname;
  if (!path || path.endsWith('/')) return text ? 'resource.txt' : 'resource.bin';
  const leaf = uploadName(path);
  if (leaf === '.' || leaf === '..') throw invalid();
  return leaf;
}

type Reference = { clientId: string; principal: string; next: string; server: string };
function cursors(ids: IdGenerator) {
  const cache = new WeakMap<Client, Map<string, Reference>>();
  return (client: Client, server: string, { clientId, principal }: ConnectionCaller) => {
    let pages = cache.get(client);
    if (!pages) {
      pages = new Map();
      cache.set(client, pages);
    }
    const entries = pages;
    return {
      resolve(cursor?: string) {
        if (cursor === undefined) return;
        const entry = entries.get(cursor);
        if (
          !entry ||
          entry.clientId !== clientId ||
          entry.principal !== principal ||
          entry.server !== server
        )
          throw invalid();
        return { cursor: entry.next };
      },
      issue(next?: string) {
        if (next === undefined) return null;
        if (!next || next.length > 8192) throw invalid();
        const key = ids.ulid();
        if (entries.size >= 512) {
          const oldest = entries.keys().next().value;
          if (oldest) entries.delete(oldest);
        }
        entries.set(key, { clientId, principal, next, server });
        return key;
      },
    };
  };
}
function decode(blob: unknown) {
  if (typeof blob !== 'string') throw invalid();
  if (blob.length > 4 * Math.ceil(FILE_BYTES / 3)) throw large();
  if (!z.base64().safeParse(blob).success) throw invalid();
  return Buffer.from(blob, 'base64');
}

export function createContent(d: ContentDeps): Browser {
  const page = cursors(d.ids);
  function safe<T>(value: T): T {
    const wire = JSON.stringify(value);
    if (Buffer.byteLength(wire) > RESPONSE) throw large();
    if (d.redactor.containsSecret(wire) || JSON.stringify(d.redactor.redactValue(value)) !== wire)
      throw invalid();
    return value;
  }
  function checkDecoded(bytes: Buffer) {
    if (d.redactor.containsSecret(bytes.toString('utf8'))) throw invalid();
  }
  async function execute<T>(
    id: string,
    caller: ConnectionCaller,
    operation: (client: Client, signal: AbortSignal) => Promise<T>,
    timeout = LIST_MS,
    sessionId?: string,
  ) {
    const { peer, policy, release } = await d.launcher().acquire(id, 'use', caller.signal);
    const check = () => {
      if (caller.signal?.aborted) throw new KodaError('rpc.cancelled');
      if (!d.current(policy, peer.client)) throw new KodaError('mcp.not_running');
      d.check(policy, caller, sessionId);
    };
    try {
      check();
      const result = await d.request(peer.client, operation, { timeout, signal: caller.signal });
      check();
      return result;
    } finally {
      release();
    }
  }
  const command = <T>(value: T) => ({ value, changeSeq: d.feed.head() });
  return {
    listResources: ({ serverId, cursor }, caller) =>
      execute(serverId, caller, async (c, signal) => {
        if (!c.getServerCapabilities()?.resources) return { items: [], nextCursor: null };
        const token = page(c, serverId, caller);
        const ref = token.resolve(cursor);
        const { resources, nextCursor } = await c.listResources(ref, opts(signal));
        if (ref && ref.cursor === nextCursor) throw invalid();
        if (resources.length > 500) throw large();
        return safe({
          items: resources.map(({ name, uri, mimeType, size }) => ({
            name,
            uri,
            mimeType: mimeType ?? 'application/octet-stream',
            ...(size === undefined ? {} : { size }),
          })),
          nextCursor: token.issue(nextCursor),
        });
      }),
    listPrompts: ({ serverId }, caller) =>
      execute(serverId, caller, async (c, signal) => {
        if (!c.getServerCapabilities()?.prompts) return [];
        const items = await collectPages(async (cursor) => {
          const result = await c.listPrompts(cursor ? { cursor } : undefined, opts(signal));
          return {
            items: result.prompts.map((p) => ({
              name: p.name,
              title: p.title ?? p.name,
              arguments: (p.arguments ?? []).map((a) => ({
                name: a.name,
                required: a.required ?? false,
                ...(a.description === undefined ? {} : { description: a.description }),
              })),
            })),
            nextCursor: result.nextCursor,
          };
        }, d.redactor);
        return safe(items);
      }),
    async getPrompt({ serverId, name, args }, caller) {
      if (d.redactor.containsSecret(JSON.stringify(args))) throw invalid();
      const messages = await execute(
        serverId,
        caller,
        async (c, signal) => {
          const reply = await c.getPrompt({ name, arguments: args }, opts(signal, READ_MS));
          const messages = safe(
            reply.messages.map(({ role, content }) => ({ role, content: values.parse(content) })),
          );
          for (const { content } of reply.messages) {
            if (content.type === 'image' || content.type === 'audio')
              checkDecoded(decode(content.data));
            if (content.type === 'resource' && 'blob' in content.resource)
              checkDecoded(decode(content.resource.blob));
          }
          return messages;
        },
        READ_MS,
      );
      return command({ messages });
    },
    async readResource({ serverId, uri, sessionId }, caller) {
      if (d.redactor.containsSecret(uri)) throw invalid();
      const item = await execute(
        serverId,
        caller,
        async (c, signal) => {
          const result = await c.readResource({ uri }, opts(signal, READ_MS));
          const matches = result.contents.filter((i) => i.uri === uri);
          if (matches.length !== 1 || !matches[0]) throw invalid();
          return matches[0];
        },
        READ_MS,
        sessionId,
      );
      const text = 'text' in item ? item.text : undefined;
      const bytes = 'text' in item ? Buffer.from(item.text) : decode(item.blob);
      if (bytes.byteLength > FILE_BYTES) throw large();
      checkDecoded(bytes);
      const mimeType = safe(
        item.mimeType ?? (text === undefined ? 'application/octet-stream' : 'text/plain'),
      );
      if (!sessionId && text !== undefined && bytes.length <= INLINE)
        return command({ mimeType, text });
      const name = filename(uri, text !== undefined);
      const upload = await stageDownload(
        d.uploads,
        { name, size: bytes.length, download: async () => Readable.from([bytes]) },
        name,
        caller.signal,
        caller,
      );
      return command({ mimeType: upload.mime, blobId: upload.blobId, upload });
    },
  };
}
