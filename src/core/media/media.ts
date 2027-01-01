import type { MediaHost } from '@koda/contracts/rpc/media';
import { normaliseHost } from '@koda/contracts/security/media-host';
import type { WriteTx } from '../db';
import { KodaError, isKodaError } from '../kernel';
import { createMediaAllowlist } from '../provider-net';
import { createBlockedRedirects } from './blocked-redirects';
import { createImageCache } from './image-cache';
import type { FetchedImage, MediaDeps } from './ports';
import { createAllowOnceTokens, remoteUrl } from './tokens';

/**
 * Remote images (L03 §3, §5.10, §5.11): `media.allowOnce`, `media.addHost` and the Core side of
 * `koda-img` (`fetchImage`, asked by main). A URL is fetched only through `net.guardedFetch`
 * consumer `image-proxy` (SSRF rules, 10 MiB, image types only), and only when it matches
 * `media_allowlist` (every hop) or carries a valid `allowOnce` token (which covers its redirects).
 * For a URL matched by a `default` row the query string is dropped before the fetch. Tainted runs
 * (L09): the Core stores their remote images as placeholders even for allow-listed hosts (U's
 * `render_block`), so only a click — a token — loads them.
 */

export { normaliseHost };

type Change = (tx: WriteTx, host: string, changed: boolean) => number;

export function createMedia(deps: MediaDeps) {
  const tokens = createAllowOnceTokens(deps);
  const redirects = createBlockedRedirects(deps.clock);
  const cache = createImageCache({ dir: deps.cacheDir, clock: deps.clock });
  const allowlist = createMediaAllowlist(deps.db);

  async function fetchImage(input: {
    url: string;
    token?: string | undefined;
  }): Promise<FetchedImage> {
    let url: URL;
    try {
      url = remoteUrl(input.url);
    } catch {
      return { status: 'failed', code: 'net.blocked_scheme' };
    }
    const remember = redirects.begin(input.url);
    const grant = tokens.check(input.token, input.url);
    const source = allowlist.source(url);
    if (!source && grant === null) return { status: 'blocked', host: url.hostname };
    const target = new URL(url);
    if (source === 'default' && grant === null) target.search = '';
    const cached = cache.get(target.href);
    if (cached) return { status: 'ok', ...cached };
    if (!source && grant === 'cached') return { status: 'blocked', host: url.hostname };
    if (grant === 'fresh' && input.token !== undefined) tokens.use(input.token);
    return fetchRemote(target, grant === 'fresh', remember);
  }

  async function fetchRemote(
    target: URL,
    allowedOnce: boolean,
    remember: (host: string) => void,
  ): Promise<FetchedImage> {
    let blockedHost: string | undefined;
    try {
      const response = await deps.guarded.fetch('image-proxy', target.href, {
        allowedOnce,
        onBlockedMediaHost: (host) => {
          blockedHost = host;
        },
      });
      if (response.status !== 200 || response.contentType === null) {
        return { status: 'failed', code: 'provider.bad_response' };
      }
      cache.put(target.href, response.contentType, response.body);
      return { status: 'ok', contentType: response.contentType, data: response.body };
    } catch (error) {
      if (isKodaError(error)) {
        if (error.code === 'net.ssrf_blocked' && blockedHost) {
          remember(blockedHost);
          return { status: 'blocked', host: blockedHost };
        }
        return { status: 'failed', code: error.code };
      }
      deps.logger.warn('image fetch failed', { error });
      return { status: 'failed', code: 'core.internal' };
    }
  }

  const grants = deps.db.conn.prepare(
    'select host, source, path_prefix as pathPrefix from media_allowlist order by host',
  );
  const grant = deps.db.conn.prepare(
    `insert into media_allowlist (host, source, path_prefix, added_at) values (?, 'user', null, ?)
      on conflict (host) do update set source = 'user', path_prefix = null, added_at = excluded.added_at
      where source <> 'user'`,
  );
  const revoke = deps.db.conn.prepare('delete from media_allowlist where host = ?');

  function changeHost(raw: string, action: 'add' | 'remove', feed: Change) {
    const host = normaliseHost(raw);
    if (!host) throw new KodaError('rpc.invalid_input', { detail: 'host' });
    const changeSeq = deps.db.write((tx) => {
      const result = action === 'add' ? grant.run(host, deps.clock.now()) : revoke.run(host);
      return feed(tx, host, result.changes > 0);
    });
    return { value: { ok: true as const }, changeSeq };
  }

  return {
    /** `media.allowOnce` (local-only): a token for that one URL, valid 10 min. */
    allowOnce(input: { url: string }): { token: string } {
      remoteUrl(input.url);
      return { token: tokens.issue(input.url) };
    },
    blockedRedirect: ({ url }: { url: string }) => ({ host: redirects.lookup(url) }),
    listHosts: () => ({ items: grants.all() as MediaHost[] }),
    addHost: (input: { host: string }, feed: Change) => changeHost(input.host, 'add', feed),
    removeHost: (input: { host: string }, feed: Change) => changeHost(input.host, 'remove', feed),
    fetchImage,
  };
}

export type Media = ReturnType<typeof createMedia>;
