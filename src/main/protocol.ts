import { normalize, join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { protocol, session, type Protocol } from 'electron';

/** The renderer origin in production (L03 §5.8, L01 §3.1). */
export const APP_SCHEME = 'app';
export const APP_ORIGIN = 'app://koda';

/** Production CSP, sent as a response header so `frame-ancestors` applies (spike S2 §E). */
export const PRODUCTION_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: koda-img: koda-blob:",
  "media-src 'self' data: blob: koda-blob:",
  'frame-src koda-frame: koda-artifact:',
  "font-src 'self' data:",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
  "object-src 'none'",
].join('; ');

/** Dev-only CSP for the Vite dev server (HMR needs inline/eval scripts and a websocket). */
export const DEV_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: koda-img: koda-blob:",
  "media-src 'self' data: blob: koda-blob:",
  'frame-src koda-frame: koda-artifact:',
  "font-src 'self' data:",
  "connect-src 'self' ws://localhost:* http://localhost:*",
  "object-src 'none'",
].join('; ');

/** Must run before `app.whenReady()`. */
export function registerAppScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
    { scheme: IMAGE_SCHEME, privileges: { standard: true, secure: true } },
    { scheme: 'koda-blob', privileges: { standard: true, secure: true, stream: true } },
    { scheme: 'koda-frame', privileges: { standard: true, secure: true } },
    { scheme: 'koda-artifact', privileges: { standard: true, secure: true } },
  ]);
}

/**
 * Serves `rendererDir` under `app://koda/` with the production CSP; refuses path traversal. A window
 * with a session of its own gives that session's `protocol`.
 */
export function serveRenderer(rendererDir: string, to: Protocol = protocol): void {
  const root = normalize(rendererDir);
  // Reading the built bundle must never require a file: exception in the renderer session.
  const files = session.fromPartition('koda-main');
  to.handle(APP_SCHEME, async (request) => {
    const url = new URL(request.url);
    if (url.host !== 'koda') return new Response('not found', { status: 404 });
    const file = normalize(join(root, decodeURIComponent(url.pathname)));
    if (file !== root && !file.startsWith(root + sep)) {
      return new Response('forbidden', { status: 403 });
    }
    const response = await files.fetch(pathToFileURL(file).toString());
    const headers = new Headers(response.headers);
    headers.set('Content-Security-Policy', PRODUCTION_CSP);
    headers.set('X-Content-Type-Options', 'nosniff');
    return new Response(response.body, { status: response.status, headers });
  });
}

/** Adds the dev CSP header to responses from the Vite dev server. */
export function applyDevCsp(devServerUrl: string): void {
  const origin = new URL(devServerUrl).origin;
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    if (!details.url.startsWith(origin + '/')) {
      callback({});
      return;
    }
    callback({
      responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [DEV_CSP] },
    });
  });
}

/** Remote images through the Core (L03 §5.8): `koda-img://proxy/<base64url(url)>[?t=<token>]`. */
export const IMAGE_SCHEME = 'koda-img';

export type FetchImage = (params: { url: string; token?: string }) => Promise<unknown>;

/**
 * Parses a `koda-img` request: host `proxy`, one path segment that is the base64url of an
 * absolute URL, an optional `t` token. Anything else is `null` (404).
 */
export function parseImageRequest(raw: string): { url: string; token?: string } | null {
  let request: URL;
  try {
    request = new URL(raw);
  } catch {
    return null;
  }
  if (request.protocol !== `${IMAGE_SCHEME}:` || request.host !== 'proxy') return null;
  const segment = request.pathname.replace(/^\//, '');
  if (segment === '' || segment.includes('/') || !/^[A-Za-z0-9_-]+$/.test(segment)) return null;
  const url = Buffer.from(segment, 'base64url').toString('utf8');
  if (url.length === 0 || url.length > 2_048) return null;
  const token = request.searchParams.get('t');
  return token ? { url, token } : { url };
}

/**
 * The answer to a parsed request from the Core's `media.fetchImage` result: the image with
 * `nosniff` and no caching by the renderer beyond the session; a blocked URL is 403 with the host
 * in `X-Koda-Blocked-Host` (the placeholder names it); anything else 502.
 */
export function imageResponse(result: unknown): Response {
  const r = result as { status?: unknown; contentType?: unknown; data?: unknown; host?: unknown };
  if (r.status === 'ok' && typeof r.contentType === 'string' && typeof r.data === 'string') {
    return new Response(Buffer.from(r.data, 'base64'), {
      status: 200,
      headers: {
        'Content-Type': r.contentType,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, max-age=600',
      },
    });
  }
  if (r.status === 'blocked' && typeof r.host === 'string') {
    return new Response(null, { status: 403, headers: { 'X-Koda-Blocked-Host': r.host } });
  }
  return new Response(null, { status: 502 });
}

/** Serves `koda-img:` by asking the Core; main never fetches a remote URL itself. */
export function serveImages(fetchImage: FetchImage): void {
  protocol.handle(IMAGE_SCHEME, async (request) => {
    const parsed = parseImageRequest(request.url);
    if (!parsed) return new Response(null, { status: 404 });
    try {
      return imageResponse(await fetchImage(parsed));
    } catch {
      return new Response(null, { status: 502 });
    }
  });
}
