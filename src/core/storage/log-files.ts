import { lstatSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const DAY = 86_400_000;
const NAME = /^core-(\d{4}-\d{2}-\d{2})\.jsonl$/;

/** L02 §5.7: the logs of the Core. Those of MCP servers have a ring of their own (L15). */
export const LOG_LIMITS = { ms: 14 * DAY, bytes: 200 * 1024 * 1024 } as const;

/**
 * Removes the files that are too old, then the oldest ones until the rest fits. The file of today
 * stays in any case: the Core writes to it. Answers how many went.
 */
export function pruneLogs(dir: string, now: number, limits: typeof LOG_LIMITS = LOG_LIMITS) {
  const today = new Date(now).toISOString().slice(0, 10);
  const files = readdirSync(dir)
    .flatMap((name) => {
      const day = NAME.exec(name)?.[1];
      if (day === undefined) return [];
      const path = join(dir, name);
      const { size } = lstatSync(path);
      return [{ day, path, size, end: Date.parse(day) + DAY }];
    })
    .sort((a, b) => b.day.localeCompare(a.day));
  let bytes = 0;
  let removed = 0;
  for (const { day, path, size, end } of files) {
    bytes += size;
    if (day >= today || (end >= now - limits.ms && bytes <= limits.bytes)) continue;
    rmSync(path, { force: true });
    removed += 1;
  }
  return removed;
}
