import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { ARTIFACT_CSP, FRAME_BOOTSTRAP, frameCsp } from '@koda/contracts/security/frame-csp';
import { pageResponse, frameResponse, parseFrameUrl } from './frame-protocol';

const id = 'b'.repeat(32);
const token = 'koda-artifact://' + id + '/';
const header = 'Content-Security-Policy';

it('L14 AC 15: accepts only canonical entry addresses, no traversal or encoded separators', () => {
  expect(parseFrameUrl(token + 'docs/index%20v1.html')).toEqual({
    kind: 'artifact',
    id,
    path: 'docs/index v1.html',
  });
  expect(parseFrameUrl('koda-frame://' + id + '/')).toEqual({ kind: 'frame', id });
  for (const tail of [
    '../index.html',
    '%2e%2e/index.html',
    'foo/../index.html',
    '/.env',
    '..%2findex.html',
    '%5Cfoo',
    'file:bad',
    'a\\b',
    '%XX',
    '%00',
    '',
    'a//b',
    '.env',
  ]) {
    expect(parseFrameUrl(token + tail)).toBeNull();
  }
  for (const url of [
    'https://' + id + '/',
    'koda-frame://' + id + '/path',
    'koda-frame://' + id + '/?x=1',
    'koda-artifact://x@' + id + '/a',
    'koda-artifact://' + id + ':99/a',
  ]) {
    expect(parseFrameUrl(url)).toBeNull();
  }
});

it('L03 AC 35: serves the shared policies and first script on the protocol and device source', async () => {
  for (const connectDomains of [[], ['https://allowed.frames.test']]) {
    const data = Buffer.from('<script>takeAction()</script>').toString('base64');
    const frame = frameResponse({ kind: 'mcp-app', connectDomains, data });
    expect(frame.headers.get(header)).toBe(frameCsp(connectDomains));
    expect(frame.headers.get('Referrer-Policy')).toBe('no-referrer');
    expect(frame.headers.get('X-DNS-Prefetch-Control')).toBe('off');
    expect(await frame.text()).toBe(
      '<script>' + FRAME_BOOTSTRAP + '</script><script>takeAction()</script>',
    );
    expect(frameResponse({ kind: 'artifact', connectDomains, data }).headers.get(header)).toBe(
      ARTIFACT_CSP,
    );
  }
});

it('L14 AC 14: reads bounded chunks by decoded offset and prepends a bootstrap to each HTML document', async () => {
  const source = Buffer.from('a'.repeat(263_000));
  const read = vi.fn(async (offset: number) => ({
    mime: 'text/html',
    size: source.length,
    data: source.subarray(offset, offset + 262_144).toString('base64'),
  }));
  const response = await pageResponse(read);
  expect(response.headers.get(header)).toBe(ARTIFACT_CSP);
  expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
  expect(await response.text()).toBe(
    '<script>' + FRAME_BOOTSTRAP + '</script>' + source.toString(),
  );
  expect(read.mock.calls.map(([offset]) => offset)).toEqual([0, 262_144]);
  const denied = await pageResponse(async () => null);
  expect(denied.status).toBe(404);
});

it('fails a partial response on a changed size, expiry or empty slice', async () => {
  for (const next of [
    null,
    { size: 3, mime: 'text/plain', data: 'YQ==' },
    { size: 2, mime: 'text/plain', data: '' },
  ]) {
    const first = { size: 2, mime: 'text/plain', data: 'YQ==' };
    const response = await pageResponse(async (offset) => (offset === 0 ? first : next));
    await expect(response.text()).rejects.toThrow();
  }
});

vi.mock('electron', () => ({ protocol: {}, session: {} }));
it('L03 AC 55: keeps page navigation and local blob directives aligned with the desktop meta policy', async () => {
  const meta = readFileSync('src/renderer/index.html', 'utf8');
  const { PRODUCTION_CSP, DEV_CSP } = await import('./protocol');
  for (const directive of [
    'frame-src koda-frame: koda-artifact:',
    "img-src 'self' data: blob: koda-img: koda-blob:",
    "media-src 'self' data: blob: koda-blob:",
  ]) {
    for (const policy of [meta, PRODUCTION_CSP, DEV_CSP]) expect(policy).toContain(directive);
  }
});
