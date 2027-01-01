import { lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Entries under a directory for step 20 (bulk delete), by `lstat` (links are never followed,
 * §5.9 step 6), stopping past `limit`. A directory that cannot be read counts what it could read.
 */
export function countEntries(abs: string, limit: number): number {
  let count = 0;
  const stack = [abs];
  while (stack.length > 0 && count <= limit) {
    const dir = stack.pop() ?? '';
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      count++;
      if (count > limit) break;
      const child = join(dir, name);
      try {
        if (lstatSync(child).isDirectory()) stack.push(child);
      } catch {
        // vanished
      }
    }
  }
  return Math.min(count, limit);
}
