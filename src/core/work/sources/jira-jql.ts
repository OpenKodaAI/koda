import { KodaError } from '../../kernel';

/** JQL with words of the user in it. */

export const quoted = (text: string) => `"${text.replace(/["\\]/g, '\\$&')}"`;

/** One clause: it must not end the brackets around it or choose the order. */
export function clauseOf(filter: string): string {
  const bare = filter.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '""');
  let depth = 0;
  for (const sign of bare) {
    if (sign === '(') depth += 1;
    if (sign === ')') depth -= 1;
    if (depth < 0) break;
  }
  const open = /["']/.test(bare.replaceAll('""', ''));
  if (depth !== 0 || open || /\border\s+by\b/i.test(bare))
    throw new KodaError('tasks.invalid_filter');
  return filter.trim();
}
