import type { ProviderBrand } from '@koda/contracts/entities/provider';
import type { CommandResult } from '../db';
import { effectiveBaseUrl } from './connections';
import { providersChange, type ProvidersContext } from './context';
import { watchStatus } from './status';
import { isLoopbackUrl } from './urls';

/**
 * `providers.discoverLocal` (L04 §5.7; breakdown §4.1 rule 6): provider-net probes the loopback
 * literals only. A found server is reported ("Detected"); no connection is ever created here. The
 * answer also refreshes the status of local connections on this machine (§4.2: `connected` while
 * the server answered the last discovery round).
 */

export interface Found {
  brand: ProviderBrand;
  baseUrl: string;
  models: number;
}

/** `loopback:<port>` for a loopback URL, so `127.0.0.1`, `[::1]` and `localhost` compare equal. */
function loopbackKey(ctx: ProvidersContext, raw: string): string | null {
  if (!isLoopbackUrl(ctx, raw)) return null;
  try {
    const url = new URL(raw);
    const port = url.port || (url.protocol === 'https:' ? '443' : '80');
    return `loopback:${port}`;
  } catch {
    return null;
  }
}

export async function discoverLocal(
  ctx: ProvidersContext,
): Promise<CommandResult<{ found: Found[] }>> {
  const servers = await ctx.net.discoverLocal();
  const found: Found[] = [];
  const seen = new Set<string>();
  for (const s of servers) {
    const key = loopbackKey(ctx, s.baseUrl);
    if (key === null || seen.has(key)) continue;
    seen.add(key);
    found.push({
      brand: s.server === 'ollama' ? 'ollama' : 'custom',
      baseUrl: s.baseUrl,
      models: s.models,
    });
  }
  const changed: string[] = [];
  const watches: ReturnType<typeof watchStatus>[] = [];
  for (const row of ctx.store.connections()) {
    const def = ctx.store.credentials(row.id).find((c) => c.id === row.default_credential_id);
    if (def?.kind !== 'local') continue;
    const url = effectiveBaseUrl(row);
    const key = url === null ? null : loopbackKey(ctx, url);
    if (key === null) continue; // a LAN server is probed by its own test, not by discovery
    const answered = seen.has(key);
    if (ctx.boot.localAnswered.get(row.id) === answered) continue;
    watches.push(watchStatus(ctx, row.id));
    ctx.boot.localAnswered.set(row.id, answered);
    changed.push(row.id);
  }
  const value = { found: found.slice(0, 8) };
  if (changed.length === 0) return { value, changeSeq: ctx.feed.head() };
  const changeSeq = ctx.db.write((tx) =>
    ctx.feed.append(
      tx,
      changed.map((id) => providersChange(id)),
    ),
  );
  for (const w of watches) w.settle();
  return { value, changeSeq };
}
