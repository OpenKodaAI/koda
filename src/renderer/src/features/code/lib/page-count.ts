import type { PagedQueryResult } from '@/services';
type Page = Pick<PagedQueryResult<unknown>, 'status' | 'hasMore'>;

/** Paged totals are lower bounds until every constituent feed has loaded. */
export function pageCount(label: string, count: number, ...feeds: Page[]) {
  if (feeds.some((feed) => feed.status !== 'ready')) return { label: label + ' —' };
  if (feeds.some((feed) => feed.hasMore)) return { label: label + ' ' + count + '+' };
  return { label, count };
}
