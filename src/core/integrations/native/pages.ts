import { KodaError } from '../../kernel';
export function incomplete(): never {
  throw new KodaError('knowledge.source_unavailable');
}
export function bound(count: number) {
  if (count > 10000) incomplete();
}
export async function pages<T>(
  start: string | undefined,
  load: (
    token: string | undefined,
  ) => Promise<{ items: T[]; next?: string | undefined; end?: string | undefined }>,
) {
  const seen = new Set<string | undefined>();
  const items: T[] = [];
  let token = start;
  for (;;) {
    if (seen.has(token) || seen.size >= 1000) incomplete();
    seen.add(token);
    const page = await load(token);
    bound(items.length + page.items.length);
    items.push(...page.items);
    if (!page.next) return { items, end: page.end };
    token = page.next;
  }
}
