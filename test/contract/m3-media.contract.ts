import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { KodaClient } from '@koda/contracts/rpc';
import { LEGS, type ContractBackend } from './transport';

/**
 * `media.allowOnce` / `media.addHost` (L03 §3, click-to-load remote images) on both legs: a token
 * for an `http(s)` URL, `net.blocked_scheme` for any other scheme, a host-wide row for a host
 * name and `rpc.invalid_input` for anything else.
 */

async function codeOf(call: Promise<unknown>): Promise<string> {
  try {
    await call;
  } catch (error) {
    return (error as { code?: string }).code ?? 'unknown';
  }
  return 'ok';
}

for (const leg of LEGS) {
  describe.skipIf(!leg.enabled)(`media on the ${leg.name} Core (L03 §3)`, () => {
    let backend: ContractBackend | undefined;
    const ready = (): ContractBackend => {
      if (!backend) throw new Error(`the ${leg.name} backend did not start`);
      return backend;
    };
    const client = (): KodaClient => ready().client;

    beforeAll(async () => {
      backend = await leg.factory('empty');
    }, 30_000);
    afterAll(async () => {
      await backend?.close();
      backend = undefined;
    });

    it('L03 AC 16: links.preview rejects unsupported schemes and non-public addresses', async () => {
      const preview = (url: string) => codeOf(client().links.preview({ url }));
      expect(await preview('file:///tmp/page')).toBe('net.blocked_scheme');
      for (const host of [
        '127.0.0.1',
        '169.254.169.254',
        '[::1]',
        '[64:ff9b::a00:5]',
        '[2002:a00:5::]',
        '192.0.0.8',
        '198.18.0.1',
        '240.0.0.1',
      ]) {
        expect(await preview('http://' + host + '/'), host).toBe('net.ssrf_blocked');
      }
    });

    it('media.allowOnce gives a token for an http(s) URL and refuses other schemes', async () => {
      const result = await client().media.allowOnce({ url: 'https://img.example/cat.png' });
      // A command result like every command's (renderer fixer's request).
      expect(result.changeSeq).toBeGreaterThanOrEqual(0);
      expect(result.value.token.length).toBeGreaterThanOrEqual(16);
      expect(await codeOf(client().media.allowOnce({ url: 'javascript:alert(1)' }))).toBe(
        'net.blocked_scheme',
      );
      expect(await codeOf(client().media.allowOnce({ url: 'file:///etc/passwd' }))).toBe(
        'net.blocked_scheme',
      );
    });

    it('media.blockedRedirect never invents a redirect or grants a host on lookup', async () => {
      const api = client().media;
      const url = 'https://img.example/unseen.png';
      const before = await api.listHosts({});
      expect(await api.blockedRedirect({ url })).toEqual({ host: null });
      expect(await api.listHosts({})).toEqual(before);
    });

    it('media.listHosts distinguishes prefixes from host grants and media.removeHost revokes both', async () => {
      const api = client().media;
      const host = 'secure.gravatar.com';
      const listed = await api.listHosts({});
      expect(listed.items).toContainEqual({ host, source: 'default', pathPrefix: '/avatar/' });
      const removed = await api.removeHost({ host });
      expect(removed.value.ok).toBe(true);
      expect((await api.listHosts({})).items.map((row) => row.host)).not.toContain(host);
      const added = await api.addHost({ host: 'SECURE.Gravatar.COM.' });
      expect(added.changeSeq).toBeGreaterThan(removed.changeSeq);
      expect((await api.listHosts({})).items).toContainEqual({
        host,
        source: 'user',
        pathPrefix: null,
      });
      await api.removeHost({ host });
      expect((await api.listHosts({})).items.map((row) => row.host)).not.toContain(host);
      expect(await codeOf(api.removeHost({ host: 'a/b' }))).toBe('rpc.invalid_input');
    });

    it('media.addHost adds a host and refuses what is not a host name', async () => {
      const added = await client().media.addHost({ host: 'img.example' });
      expect(added.value).toEqual({ ok: true });
      expect(added.changeSeq).toBeGreaterThan(0);
      expect(await codeOf(client().media.addHost({ host: 'https://x.example/path' }))).toBe(
        'rpc.invalid_input',
      );
    });
  });
}
