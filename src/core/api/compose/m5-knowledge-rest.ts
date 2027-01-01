import * as z from 'zod';
import { SecretRefSchema } from '@koda/contracts/entities/vault';
import { KodaError } from '../../kernel';
import type { ConnectorAccount, Listing } from '../../knowledge';
import type { KnowledgeRuntime } from './m5-knowledge';
import { invalid, pageId, parse } from './m5-knowledge-pages';

const origin = 'https://api.notion.com';
const limit = 4_194_304;
const richText = z.array(z.object({ plain_text: z.string() }));
const page = z.object({
  id: pageId,
  properties: z.record(z.string(), z.object({ type: z.string(), title: richText.optional() })),
});
const block = z
  .object({ id: pageId, type: z.string().regex(/^[a-z_0-9]+$/), has_children: z.boolean() })
  .catchall(z.unknown());
const fields = z.object({ rich_text: richText.optional(), title: z.string().optional() });
const batch = z.object({
  results: z.array(z.unknown()).max(100),
  has_more: z.boolean(),
  next_cursor: z.string().min(1).max(4096).nullable().optional(),
});
async function read(response: Response, token: string) {
  if (response.redirected || !response.ok) {
    await response.body?.cancel();
    if (response.status === 401) throw new KodaError('integrations.account_expired');
    if (response.status === 403) throw new KodaError('integrations.scope_missing');
    return invalid();
  }
  const reader = response.body?.getReader();
  if (!reader) return invalid();
  let size = 0;
  const chunks: Uint8Array[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel();
      return invalid();
    }
    chunks.push(value);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (raw.includes(token)) return invalid();
  try {
    return parse(batch, JSON.parse(raw));
  } catch {
    return invalid();
  }
}
function credential(d: KnowledgeRuntime, accountId: string) {
  d.policy.requireApiScopes('notion', accountId, ['read_content']);
  const ref = parse(
    SecretRefSchema,
    d.db.conn
      .prepare(
        "SELECT api_secret_ref FROM integration_accounts WHERE id=? AND integration_id='notion'",
      )
      .pluck()
      .get(accountId),
  );
  return d.secrets.store.resolve(ref, { targetOrigin: origin });
}
async function request(
  d: KnowledgeRuntime,
  accountId: string,
  signal: AbortSignal,
  id?: string,
  cursor?: string,
) {
  const timeout = new AbortController();
  const stop = d.clock.setTimer(30000, () => timeout.abort());
  try {
    signal.throwIfAborted();
    const token = credential(d, accountId);
    if (!token || /\s/.test(token)) return invalid();
    if (id && d.secrets.redactor.containsSecret(id)) return invalid();
    const resource = id ? '/v1/blocks/' + parse(pageId, id) + '/children' : '/v1/search';
    const url = new URL(resource, origin);
    if (id && cursor) url.searchParams.set('start_cursor', cursor);
    const query = {
      filter: { property: 'object', value: 'page' },
      sort: { direction: 'descending', timestamp: 'last_edited_time' },
      start_cursor: cursor,
    };
    const req = new Request(url, {
      signal: AbortSignal.any([timeout.signal, signal]),
      redirect: 'manual',
      method: id ? 'GET' : 'POST',
      body: id ? null : JSON.stringify(query),
      headers: {
        Authorization: 'Bearer ' + token,
        'Notion-Version': '2026-12-01',
        'Content-Type': 'application/json',
      },
    });
    const response = await d.transport.send(req, { kind: 'integration', origins: [origin] });
    const result = await read(response, token);
    req.signal.throwIfAborted();
    if (
      credential(d, accountId) !== token ||
      d.secrets.redactor.containsSecret(JSON.stringify(result))
    )
      return invalid();
    return result;
  } finally {
    stop();
  }
}
export function notionRest(
  d: KnowledgeRuntime,
  accountId: string,
  check: () => void,
): ConnectorAccount {
  async function* pages(caller: AbortSignal, id?: string) {
    const signal = d.accounts.activeSignal(accountId, caller);
    const cursors = new Set<string>();
    let cursor: string | undefined;
    let count = 0;
    do {
      check();
      const result = await request(d, accountId, signal, id, cursor);
      check();
      signal.throwIfAborted();
      count += result.results.length;
      if (count > 2000) return invalid();
      yield* result.results;
      if (!result.has_more) return;
      if (!result.next_cursor || cursors.has(result.next_cursor) || cursors.size >= 100)
        return invalid();
      cursor = result.next_cursor;
      cursors.add(cursor);
    } while (cursor);
  }
  async function blocks(id: string, signal: AbortSignal) {
    const lines: string[] = [];
    const children = [];
    let bytes = 0;
    for await (const raw of pages(signal, id)) {
      const value = parse(block, raw);
      const data = parse(fields, value[value.type]);
      const text = data.rich_text?.map((t) => t.plain_text).join('') ?? data.title;
      if (text) {
        bytes += Buffer.byteLength(text);
        if (bytes > limit) return invalid();
        lines.push(text);
      }
      if (value.has_children || value.type === 'child_page')
        children.push({
          externalId: value.id,
          name: (text || value.id).slice(0, 512),
          mime: 'text/markdown',
        });
    }
    return { bytes: Buffer.from(lines.join('\n\n')), children };
  }
  return {
    id: accountId,
    brand: 'notion',
    mode: 'api',
    async browse({ parentId }) {
      const signal = new AbortController().signal;
      if (parentId)
        return (await blocks(parentId, signal)).children.map(({ externalId, name }) => ({
          externalId,
          name,
          kind: 'page',
        }));
      const items: Listing = [];
      for await (const raw of pages(signal)) {
        const { id, properties } = parse(page, raw);
        const name = Object.values(properties)
          .find((p) => p.type === 'title')
          ?.title?.map((t) => t.plain_text)
          .join('');
        items.push({ externalId: id, name: (name || id).slice(0, 512), kind: 'page' });
      }
      return items;
    },
    fetchFile: (id, _mime, signal) => blocks(id, signal),
  };
}
