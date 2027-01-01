import { isId } from '../ids';

/** Shared bound for search index titles and the ranges in project hits (L25 §2.1). */
export const SEARCH_TITLE_MAX = 300;

/** L20 uses repository-scoped numbers. Parse the compound key before creating an in-app route. */
export function pullSearchTarget(key: string) {
  const [repoId, n, ...tail] = key.split('#');
  if (tail.length || !isId('rep', repoId) || !n || !isPullQuery('#' + n)) return;
  return { repoId, number: Number(n) };
}

export function isPullQuery(text: string) {
  return /^#[1-9][0-9]*$/.test(text) && Number.isSafeInteger(Number(text.slice(1)));
}
