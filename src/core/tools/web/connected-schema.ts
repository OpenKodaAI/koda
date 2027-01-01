import * as z from 'zod';
import { KodaError } from '../../kernel';
import { publicSearchUrl } from '../../provider-net';
import type { SecretRedactor } from '../../secrets';
import { searchBounds, searchResults, WebSearchInputSchema } from './web-search';

const annotations = { title: z.string().optional(), description: z.string().optional() };
const text = z.strictObject({
  ...annotations,
  type: z.literal('string'),
  minLength: z.int().nonnegative().optional(),
  maxLength: z.int().positive().optional(),
});
const count = z.strictObject({
  ...annotations,
  type: z.enum(['number', 'integer']),
  default: z.int().optional(),
  minimum: z.int().optional(),
  maximum: z.int().optional(),
});
const fields = z.strictObject({
  query: text,
  site: text.optional(),
  max_results: count.optional(),
  recency_days: count.optional(),
});
const contract = z.strictObject({
  ...annotations,
  type: z.literal('object'),
  properties: fields,
  required: z.array(fields.keyof()).optional(),
  additionalProperties: z.boolean().optional(),
  $schema: z.string().optional(),
});
const valid = (lo: number, hi: number) => lo <= hi;

// Only Koda's own descriptions and the intersection of the two ranges reach the model.
export function connectedInput(raw: unknown) {
  const parsed = contract.safeParse(raw).data;
  if (!parsed) return;
  const { query, site, max_results: max, recency_days: days } = parsed.properties;
  if (parsed.required?.some((k) => k !== 'query' && k !== 'max_results')) return;
  if (parsed.required?.includes('max_results') && !max) return;
  const bounds = (field: z.infer<typeof text> | undefined, limit: number) =>
    [Math.max(1, field?.minLength ?? 1), Math.min(limit, field?.maxLength ?? limit)] as const;
  const range = (field: z.infer<typeof count> | undefined, limit: number) =>
    [Math.max(1, field?.minimum ?? 1), Math.min(limit, field?.maximum ?? limit)] as const;
  const q = bounds(query, searchBounds.query),
    s = bounds(site, searchBounds.site),
    m = range(max, searchBounds.results),
    d = range(days, searchBounds.days);
  if (
    !valid(...q) ||
    !valid(...s) ||
    !valid(...d) ||
    m[0] > searchBounds.defaultResults ||
    m[1] < searchBounds.defaultResults
  )
    return;
  const schema = z.strictObject({
    query: z.string().min(q[0]).max(q[1]),
    max_results: z.int().min(m[0]).max(m[1]).optional(),
    ...(site ? { site: z.string().min(s[0]).max(s[1]).optional() } : {}),
    ...(days ? { recency_days: z.int().min(d[0]).max(d[1]).optional() } : {}),
  });
  return {
    schema: z.toJSONSchema(schema, { io: 'input' }),
    args(raw: unknown): Record<string, unknown> | undefined {
      if (!schema.safeParse(raw).success) return;
      const data = WebSearchInputSchema.safeParse(raw).data;
      if (!data?.query.trim()) return;
      const { max_results, ...other } = data;
      return max ? { ...other, max_results } : other;
    },
  };
}

const result = z.strictObject({
  url: z.string().min(1).max(2048),
  title: z.string().max(4096).optional(),
  snippet: z.string().max(16384).optional(),
  site: z.string().max(searchBounds.site).optional(),
  published_at: z.string().max(256).optional(),
});
const results = z.strictObject({ results: z.array(result).max(100) });
export function connectedOutput(
  raw: unknown,
  limit: number,
  redactor: Pick<SecretRedactor, 'redact'>,
) {
  const data = results.safeParse(raw).data;
  if (!data) throw new KodaError('provider.bad_response');
  const items = data.results.slice(0, limit).map((item) => {
    const url = publicSearchUrl(item.url);
    if (url.length > 2048 || redactor.redact(url).text !== url)
      throw new KodaError('provider.bad_response');
    return { ...item, url };
  });
  return searchResults(items);
}
