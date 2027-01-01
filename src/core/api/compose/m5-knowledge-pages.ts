import * as z from 'zod';
import { KodaError } from '../../kernel';
import type { ConnectorAccount, Listing } from '../../knowledge';
import type { KnowledgeRuntime } from './m5-knowledge';

export const pageTools = {
  notion: ['notion-search', 'notion-fetch'],
  confluence: ['searchConfluence', 'getConfluenceContent'],
} as const;
export type Pages = keyof typeof pageTools;
export const pageId = z.string().regex(/^[a-zA-Z0-9_-]{1,256}$/);
const title = z.string().min(1).max(512);
const page = z.object({ id: pageId, title });
const results = z.object({ results: z.array(page).max(2000) });
const html = z.object({ body: z.object({ storage: z.object({ value: z.string() }) }) });
const content = z.object({
  id: pageId.optional(),
  children: z.array(page).max(2000).optional(),
  text: z.string().optional(),
  body: html.shape.body.optional(),
});
const result = z.object({
  isError: z.boolean().optional(),
  structuredContent: z.record(z.string(), z.unknown()).optional(),
  content: z.array(z.object({ type: z.literal('text'), text: z.string().max(4_194_304) })).max(32),
});
export function invalid(): never {
  throw new KodaError('knowledge.source_unavailable');
}
export function parse<T>(schema: z.ZodType<T>, value: unknown) {
  const parsed = schema.safeParse(value);
  if (!parsed.success) return invalid();
  return parsed.data;
}
function decode(raw: unknown, plain: boolean) {
  const data = parse(result, raw);
  if (data.isError) return invalid();
  if (data.structuredContent) return data.structuredContent;
  const value = data.content.map((c) => c.text).join('\n');
  if (!value.trim() || Buffer.byteLength(value) > 4_194_304) return invalid();
  try {
    return JSON.parse(value) as unknown;
  } catch {
    if (plain && !/^\s*[[{]/.test(value)) return { text: value };
    return invalid();
  }
}
function entries(raw: unknown): Listing {
  return parse(results, raw).results.map(({ id, title }) => ({
    externalId: id,
    name: title,
    kind: 'page',
  }));
}
function document(brand: Pages, id: string, raw: unknown) {
  const doc = parse(content, raw);
  if (doc.id !== undefined && doc.id !== id) return invalid();
  const text = doc.body?.storage.value ?? doc.text;
  if (text === undefined || Buffer.byteLength(text) > 4_194_304) return invalid();
  const mime = brand === 'notion' ? 'text/markdown' : 'text/html';
  return {
    bytes: Buffer.from(text),
    children: (doc.children ?? []).map((child) => ({
      externalId: child.id,
      name: child.title,
      mime,
    })),
  };
}
const dateSearch = z.object({
  properties: z.object({
    filters: z.object({
      properties: z.object({
        created_time: z.object({
          properties: z.object({
            start_date: z.object({ type: z.literal('string'), format: z.literal('date') }),
          }),
        }),
      }),
    }),
  }),
});
function notionSearch(schema: string) {
  // An editor or creator filter would hide pages the account can read.
  return dateSearch.safeParse(JSON.parse(schema)).success
    ? { query: '', filters: { created_time: { start_date: '1970-01-01' } } }
    : { query: '' };
}
const completion = z.object({
  notices: z.array(z.unknown()).optional(),
  has_more: z.boolean().optional(),
  truncated: z.boolean().optional(),
  next_cursor: z.string().nullable().optional(),
});
export function mcpPages(
  brand: Pages,
  accountId: string,
  d: KnowledgeRuntime,
  check: () => string,
): ConnectorAccount {
  const [search, fetch] = pageTools[brand];
  async function call(tool: string, args: Record<string, unknown>, signal: AbortSignal) {
    check();
    signal.throwIfAborted();
    if (d.secrets.redactor.containsSecret(JSON.stringify(args))) return invalid();
    const raw = await d.mcp.callInternal({
      integrationAccountId: accountId,
      tool,
      args,
      purpose: 'knowledge',
      signal,
    });
    signal.throwIfAborted();
    check();
    const data = decode(raw, tool === fetch);
    if (d.secrets.redactor.containsSecret(JSON.stringify(data))) return invalid();
    const status = parse(completion, data);
    if (status.notices?.length || status.has_more || status.truncated || status.next_cursor)
      throw new KodaError('knowledge.truncated');
    return data;
  }
  return {
    id: accountId,
    brand,
    mode: 'mcp',
    async browse({ parentId }) {
      const signal = new AbortController().signal;
      if (parentId)
        return (
          (await this.fetchFile(parentId, '', signal)).children?.map(({ externalId, name }) => ({
            externalId,
            name,
            kind: 'page',
          })) ?? []
        );
      return entries(
        await call(
          search,
          brand === 'notion' ? notionSearch(check()) : { cql: 'type = page' },
          signal,
        ),
      );
    },
    async fetchFile(externalId, _mime, signal) {
      const id = parse(pageId, externalId);
      return document(
        brand,
        id,
        await call(fetch, brand === 'notion' ? { id } : { contentId: id }, signal),
      );
    },
  };
}
