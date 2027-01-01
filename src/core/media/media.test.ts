import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import { KodaError } from '../kernel';
import { tempDir } from '../kernel/testing';
import type { GuardedFetch } from '../provider-net';
import { ALLOW_ONCE_TTL_MS, createMedia, normaliseHost } from './index';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

/** A guarded fetch stand-in: records each fetch and its options; answers a PNG. */
function fakeGuarded(
  answer?: (url: string, onBlocked?: (host: string) => void) => never | undefined,
) {
  const calls: { consumer: string; url: string; allowedOnce: boolean }[] = [];
  const guarded = {
    fetch(
      consumer: string,
      url: string,
      options?: { allowedOnce?: boolean; onBlockedMediaHost?: (host: string) => void },
    ) {
      calls.push({ consumer, url, allowedOnce: options?.allowedOnce === true });
      answer?.(url, options?.onBlockedMediaHost);
      return Promise.resolve({
        url,
        status: 200,
        headers: new Headers(),
        contentType: 'image/png',
        body: PNG,
        notModified: false,
        loopback: false,
      });
    },
    close: () => undefined,
  } as unknown as GuardedFetch;
  return { guarded, calls };
}

let t: MigratedTestDb;
let dir: { path: string; cleanup(): void };
beforeEach(() => {
  t = migratedTestDb();
  dir = tempDir();
});
afterEach(() => {
  t.close();
  dir.cleanup();
});

function media(answer?: (url: string, onBlocked?: (host: string) => void) => never | undefined) {
  const g = fakeGuarded(answer);
  let n = 0;
  const m = createMedia({
    db: t.db,
    clock: t.clock,
    logger: t.logger,
    guarded: g.guarded,
    random: (size) => new Uint8Array(size).fill(++n),
    cacheDir: dir.path,
  });
  return { m, calls: g.calls };
}

const feed = () => 1;

describe('remote images (L03 §3, §5.10)', () => {
  it('a URL on no allow-list row is blocked, naming its host; nothing is fetched', async () => {
    const { m, calls } = media();
    await expect(m.fetchImage({ url: 'https://evil.example/x.png' })).resolves.toEqual({
      status: 'blocked',
      host: 'evil.example',
    });
    expect(calls).toEqual([]);
  });

  it('media.allowOnce: the token loads its one URL once through image-proxy, then only from the cache, until it expires', async () => {
    const { m, calls } = media();
    const url = 'https://img.example/cat.png?size=2';
    const { token } = m.allowOnce({ url });
    expect(await m.fetchImage({ url: 'https://img.example/other.png', token })).toMatchObject({
      status: 'blocked',
    });
    expect(await m.fetchImage({ url, token })).toEqual({
      status: 'ok',
      contentType: 'image/png',
      data: PNG,
    });
    expect(calls).toEqual([{ consumer: 'image-proxy', url, allowedOnce: true }]);
    // A re-render with the same token: served from the cache, no second fetch.
    expect(await m.fetchImage({ url, token })).toMatchObject({ status: 'ok' });
    expect(calls).toHaveLength(1);
    t.clock.advance(ALLOW_ONCE_TTL_MS);
    expect(await m.fetchImage({ url, token })).toMatchObject({ status: 'blocked' });
  });

  it('media.allowOnce refuses a scheme other than http(s) with net.blocked_scheme', () => {
    const { m } = media();
    for (const url of ['javascript:alert(1)', 'file:///etc/passwd', 'not a url']) {
      expect(() => m.allowOnce({ url })).toThrow(
        expect.objectContaining({ code: 'net.blocked_scheme' }),
      );
    }
  });

  it('a default row allows only its path prefix and drops the query string before the fetch', async () => {
    const { m, calls } = media();
    expect(
      await m.fetchImage({ url: 'https://avatars.githubusercontent.com/u/1?s=40&d=https://x' }),
    ).toMatchObject({ status: 'ok' });
    expect(calls[0]?.url).toBe('https://avatars.githubusercontent.com/u/1');
    expect(calls[0]?.allowedOnce).toBe(false);
    expect(
      await m.fetchImage({ url: 'https://avatars.githubusercontent.com/elsewhere.png' }),
    ).toMatchObject({ status: 'blocked' });
  });

  it('media.addHost adds a host-wide user row; a default row becomes host-wide', async () => {
    const { m, calls } = media();
    expect(m.addHost({ host: 'IMG.Example' }, feed)).toEqual({ value: { ok: true }, changeSeq: 1 });
    expect(await m.fetchImage({ url: 'https://img.example/any/path.png' })).toMatchObject({
      status: 'ok',
    });
    m.addHost({ host: 'gitlab.com' }, feed);
    expect(await m.fetchImage({ url: 'https://gitlab.com/logo.png' })).toMatchObject({
      status: 'ok',
    });
    expect(
      t.db.conn
        .prepare("select source, path_prefix from media_allowlist where host = 'gitlab.com'")
        .get(),
    ).toEqual({ source: 'user', path_prefix: null });
    expect(calls).toHaveLength(2);
    // An allow-listed host is never fetched over plain http.
    expect(await m.fetchImage({ url: 'http://img.example/a.png' })).toMatchObject({
      status: 'blocked',
    });
  });

  it('revokes default and custom grants, including cached bytes, and persists the removal', async () => {
    const { m, calls } = media();
    const url = 'https://gitlab.com/uploads/-/system/user/avatar/1';
    expect(m.listHosts().items).toContainEqual({
      host: 'gitlab.com',
      source: 'default',
      pathPrefix: '/uploads/-/system/user/avatar/',
    });
    expect(await m.fetchImage({ url })).toMatchObject({ status: 'ok' });
    m.removeHost({ host: 'GITLAB.COM.' }, feed);
    expect(await m.fetchImage({ url })).toMatchObject({ status: 'blocked' });
    expect(calls).toHaveLength(1);
    m.addHost({ host: 'gitlab.com' }, feed);
    expect(m.listHosts().items).toContainEqual({
      host: 'gitlab.com',
      source: 'user',
      pathPrefix: null,
    });
    m.removeHost({ host: 'gitlab.com' }, feed);
    expect(
      media()
        .m.listHosts()
        .items.map((item) => item.host),
    ).not.toContain('gitlab.com');
    expect(() => m.removeHost({ host: 'a/b' }, feed)).toThrow();
  });

  it('media.addHost refuses what is not a host name', () => {
    const { m } = media();
    for (const host of ['', 'https://x.com', 'a b', 'x.com/path', 'user@x.com', '..']) {
      expect(() => m.addHost({ host }, feed)).toThrow(
        expect.objectContaining({ code: 'rpc.invalid_input' }),
      );
    }
    expect(normaliseHost('bücher.example')).toBe('xn--bcher-kva.example');
  });

  it('L03 §5.10: a click also covers redirects from an already listed host', async () => {
    const { m, calls } = media();
    m.addHost({ host: 'img.example' }, feed);
    const url = 'https://img.example/redirects.png';
    const { token } = m.allowOnce({ url });
    expect(await m.fetchImage({ url, token })).toMatchObject({ status: 'ok' });
    expect(calls[0]?.allowedOnce).toBe(true);
  });

  it('L03 §5.10: the failed image reports the latest denied hop locally until a retry or expiry', async () => {
    const url = 'https://img.example/a.png?size=1';
    const hosts = ['first.example', 'second.example', 'third.example'];
    const { m, calls } = media((_url, onBlocked) => {
      const host = hosts.shift();
      if (host) {
        onBlocked?.(host);
        throw new KodaError('net.ssrf_blocked', { detail: 'not on the media allow-list' });
      }
    });
    m.addHost({ host: 'img.example' }, feed);
    const denied = () => m.blockedRedirect({ url }).host;
    expect(denied()).toBeNull();
    await m.fetchImage({ url });
    expect(denied()).toBe('first.example');
    expect(m.blockedRedirect({ url: url + '0' }).host).toBeNull();
    expect(media().m.blockedRedirect({ url }).host).toBeNull();
    expect(calls).toHaveLength(1);
    await m.fetchImage({ url });
    expect(denied()).toBe('second.example');
    t.clock.advance(30_000);
    expect(denied()).toBeNull();
    await m.fetchImage({ url });
    expect(denied()).toBe('third.example');
    await m.fetchImage({ url, ...m.allowOnce({ url }) });
    expect(denied()).toBeNull();
    expect(calls).toHaveLength(4);
  });

  it('a redirect off the allow-list ends as the placeholder naming the new host; SSRF refusals stay failures', async () => {
    const { m } = media((url, onBlocked) => {
      if (url.includes('redirects')) {
        onBlocked?.('tracker.example');
        throw new KodaError('net.ssrf_blocked', {
          detail: 'not on the media allow-list',
        });
      }
      throw new KodaError('net.ssrf_blocked', { detail: 'private address' });
    });
    m.addHost({ host: 'img.example' }, feed);
    expect(await m.fetchImage({ url: 'https://img.example/redirects.png' })).toEqual({
      status: 'blocked',
      host: 'tracker.example',
    });
    expect(await m.fetchImage({ url: 'https://img.example/internal.png' })).toEqual({
      status: 'failed',
      code: 'net.ssrf_blocked',
    });
  });
});
