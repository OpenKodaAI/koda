import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ net: {}, protocol: {}, session: {} }));

const { imageResponse, parseImageRequest, PRODUCTION_CSP } = await import('./protocol');

const encode = (url: string) => Buffer.from(url, 'utf8').toString('base64url');

describe('koda-img (L03 §5.8)', () => {
  it('parses koda-img://proxy/<base64url(url)>?t=<token>; anything else is not served', () => {
    const url = 'https://img.example/a.png?x=1';
    expect(parseImageRequest(`koda-img://proxy/${encode(url)}?t=tok123`)).toEqual({
      url,
      token: 'tok123',
    });
    expect(parseImageRequest(`koda-img://proxy/${encode(url)}`)).toEqual({ url });
    expect(parseImageRequest(`koda-img://other/${encode(url)}`)).toBeNull();
    expect(parseImageRequest('koda-img://proxy/')).toBeNull();
    expect(parseImageRequest(`koda-img://proxy/a/${encode(url)}`)).toBeNull();
    expect(parseImageRequest(`https://proxy/${encode(url)}`)).toBeNull();
  });

  it('answers the image with nosniff, 403 naming a blocked host, 502 otherwise', async () => {
    const ok = imageResponse({
      status: 'ok',
      contentType: 'image/png',
      data: Buffer.from('png').toString('base64'),
    });
    expect(ok.status).toBe(200);
    expect(ok.headers.get('content-type')).toBe('image/png');
    expect(ok.headers.get('x-content-type-options')).toBe('nosniff');
    expect(Buffer.from(await ok.arrayBuffer()).toString()).toBe('png');
    const blocked = imageResponse({ status: 'blocked', host: 'evil.example' });
    expect(blocked.status).toBe(403);
    expect(blocked.headers.get('x-koda-blocked-host')).toBe('evil.example');
    expect(imageResponse({ status: 'failed', code: 'net.timeout' }).status).toBe(502);
  });

  it('the production CSP admits koda-img images and no remote origin', () => {
    expect(PRODUCTION_CSP).toContain("img-src 'self' data: blob: koda-img:");
    expect(PRODUCTION_CSP).not.toMatch(/img-src[^;]*https?:/);
  });
});
