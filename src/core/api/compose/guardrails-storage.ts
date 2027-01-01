import { lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { isKodaError } from '../../kernel';
import type { AgentAccounting } from '../../storage';
import type { Kernel } from './types';

/** L09 §5.2 step 8. Only the fallback walk is cached. Ledger deltas are immediately visible. */

const TTL_MS = 60_000;

/** True when the regular files under `dir` add up to more than `limit` bytes. */
export function usageOver(dir: string, limit: number): boolean {
  return folderBytes(dir, limit) > limit;
}
function folderBytes(dir: string, limit: number) {
  try {
    const root = lstatSync(dir, { throwIfNoEntry: false });
    if (!root) return 0;
    if (!root.isDirectory()) return Infinity;
  } catch {
    return Infinity;
  }
  let used = 0;
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop() ?? '';
    let names: string[];
    try {
      names = readdirSync(current);
    } catch {
      return Infinity;
    }
    for (const name of names) {
      const child = join(current, name);
      try {
        const stat = lstatSync(child);
        if (stat.isDirectory()) stack.push(child);
        else if (stat.isFile()) used += stat.size;
      } catch {
        return Infinity;
      }
      if (used > limit) return used;
    }
  }
  return used;
}
export function storageQuotaOf(k: Kernel, accounting: Pick<AgentAccounting, 'assertQuota'>) {
  const read = k.db.conn.prepare(
    'select a.storage_limit_bytes cap,u.artifacts_bytes artifacts from agents a left join agent_storage_usage u on u.agent_id=a.id where a.id=?',
  );
  const cache = new Map<string, { at: number; dir: string; cap: number; bytes: number }>();
  return (id: string, dir: string) => {
    const row = read.get(id) as { cap: number | null; artifacts: number | null } | undefined;
    if (!row) return true;
    if (row.cap === null) return false;
    if (row.artifacts === null) return true;
    const now = k.clock.now();
    let hit = cache.get(id);
    if (!hit || hit.dir !== dir || hit.cap !== row.cap || now < hit.at || now - hit.at >= TTL_MS) {
      hit = { at: now, dir, cap: row.cap, bytes: folderBytes(dir, row.cap) };
      cache.set(id, hit);
    }
    if (hit.bytes >= row.cap) return true;
    // The output folder already contributes to the artifacts bucket. Never charge it twice.
    try {
      accounting.assertQuota(id, 1 + Math.max(0, hit.bytes - row.artifacts));
      return false;
    } catch (error) {
      if (
        isKodaError(error) &&
        ['db.busy', 'storage.quota_exceeded', 'agent.not_found'].includes(error.code)
      )
        return true;
      throw error;
    }
  };
}
