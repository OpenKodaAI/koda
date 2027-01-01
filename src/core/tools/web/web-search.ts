import * as z from 'zod';
import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import type { NativeToolSpec } from '../ui/spec';
import { normaliseUrl, type RunUrls } from './run-urls';

// Native queries execute on the provider. The pipeline admits and records matched
// receipts separately so a local retry can never issue the same search (L08 R280).
export const searchBounds = {
  query: 500,
  results: 20,
  defaultResults: 8,
  site: 253,
  days: 3650,
} as const;
export const WebSearchInputSchema = z.strictObject({
  query: z.string().min(1).max(searchBounds.query),
  max_results: z
    .number()
    .int()
    .min(1)
    .max(searchBounds.results)
    .default(searchBounds.defaultResults),
  site: z.string().min(1).max(searchBounds.site).optional(),
  recency_days: z.number().int().min(1).max(searchBounds.days).optional(),
});

export type WebSearchInput = z.infer<typeof WebSearchInputSchema>;

export interface SearchResult {
  title: string;
  url: string;
  site: string;
  snippet: string;
  published_at?: string;
}

/** The shapes the AI SDK providers give a provider-executed search result (vendor data). */
const Item = z.looseObject({
  url: z.string().max(2_048),
  title: z.string().nullish(),
  snippet: z.string().nullish(),
  content: z.string().nullish(),
  text: z.string().nullish(),
  pageAge: z.string().nullish(),
  page_age: z.string().nullish(),
  publishedDate: z.string().nullish(),
  published_at: z.string().nullish(),
});
const List = z.array(z.unknown());
const Wrapped = z.union([
  z.looseObject({ results: List }).transform((v) => v.results),
  z.looseObject({ sources: List }).transform((v) => v.sources),
]);

function itemsOf(raw: unknown): unknown[] {
  const list = List.safeParse(raw);
  if (list.success) return list.data;
  const wrapped = Wrapped.safeParse(raw);
  return wrapped.success ? wrapped.data : [];
}

/** Provider output → `{ results }`: only `http(s)` URLs, text cut to the tool's limits. */
export function searchResults(raw: unknown): SearchResult[] {
  const results: SearchResult[] = [];
  for (const candidate of itemsOf(raw)) {
    const item = Item.safeParse(candidate);
    if (!item.success) continue;
    const url = normaliseUrl(item.data.url);
    if (url === null) continue;
    const snippet = item.data.snippet ?? item.data.content ?? item.data.text ?? '';
    const published =
      item.data.published_at ?? item.data.publishedDate ?? item.data.pageAge ?? item.data.page_age;
    results.push({
      title: (item.data.title ?? url).slice(0, 500),
      url,
      site: new URL(url).hostname,
      snippet: snippet.slice(0, 500),
      ...(published ? { published_at: published.slice(0, 64) } : {}),
    });
    if (results.length === searchBounds.results) break;
  }
  return results;
}

/** Checks, shapes and records a provider-executed search result in one transaction. */
export function recordSearch(
  runUrls: RunUrls,
  tx: WriteTx,
  rootRunId: string,
  raw: unknown,
): { results: SearchResult[] } {
  const results = searchResults(raw);
  runUrls.record(
    tx,
    rootRunId,
    results.map((r) => r.url),
    'search',
  );
  return { results };
}

export function webSearchTool(): NativeToolSpec<WebSearchInput, { results: SearchResult[] }> {
  return {
    name: 'web_search',
    group: 'web',
    origin: 'native',
    description:
      'Search the web and return result titles, URLs and snippets. URLs from results may be fetched with web_fetch.',
    input: WebSearchInputSchema,
    classes: ['read', 'network'],
    taints: true,
    timeout: { defaultMs: 20_000, maxMs: 30_000 },
    maxResultTokens: 4_000,
    concurrency: 'parallel',
    deferred: false,
    providerExecuted: true,
    view: {
      kind: 'web',
      labelKey: 'tool.label.searched_web',
      activityKey: 'tool.activity.searching_web',
      target: (input) => input.query,
    },
    available: (ctx) => ctx.model.webSearch,
    execute() {
      // The provider executes it inside the model call; Koda never runs this tool itself.
      return Promise.reject(new KodaError('tool.unavailable', { detail: 'provider-executed' }));
    },
  };
}
