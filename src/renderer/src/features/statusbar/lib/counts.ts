/** What marks a figure of today as less than exact (L21 §5.8, L22 §5.1). */
export type TodayMark = '' | '≥' | '~' | '≥~';

/**
 * `≥` when some request has no price (the money shown is a lower bound), `~` when some request's
 * usage was estimated (L21 §5.8); both when both.
 */
export function todayMark(counts: { unpricedRequests: number; estimatedRequests: number }) {
  const partial = counts.unpricedRequests > 0;
  const estimated = counts.estimatedRequests > 0;
  return `${partial ? '≥' : ''}${estimated ? '~' : ''}` as TodayMark;
}
