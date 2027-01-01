/** The headers of every answer (L24 §5.3 rule 4). None of them lets another origin read it. */

/**
 * The policy of the desktop renderer (L03, `src/main/protocol.ts`) with two differences: the web
 * manifest, without which a phone cannot keep the app on its home screen, and frames, because a
 * browser has only the static page of `FRAME_PAGE` and none of the desktop's schemes. `headers.test.ts` compares.
 */
export const SHELL_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: koda-img: koda-blob:",
  "media-src 'self' data: blob: koda-blob:",
  "frame-src 'self'",
  "font-src 'self' data:",
  "connect-src 'self'",
  "manifest-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
  "object-src 'none'",
].join('; ');

/** The page around a document of an agent (L24 §5.12). */
export const FRAME_PAGE = '/frame.html';

/**
 * Its own policy, which the document inside inherits: inline scripts, and no network at all.
 * `sandbox` gives it an opaque origin even when the frame around it forgot to.
 */
export const FRAME_PAGE_CSP = [
  'sandbox allow-scripts',
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'media-src data: blob:',
  'font-src data:',
  "connect-src 'none'",
  "frame-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'self'",
].join('; ');

export function answerHeaders(options: { secure: boolean; path?: string }): Record<string, string> {
  const framed = options.path === FRAME_PAGE;
  return {
    'Content-Security-Policy': framed ? FRAME_PAGE_CSP : SHELL_CSP,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': framed ? 'SAMEORIGIN' : 'DENY',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': options.path?.startsWith('/assets/')
      ? 'public, max-age=31536000, immutable'
      : options.path === undefined || options.path === '/' || options.path === '/pair'
        ? 'no-store'
        : 'no-cache',
    ...(options.secure ? { 'Strict-Transport-Security': 'max-age=31536000' } : {}),
    // One connection, one answer: nothing waits here for a second request.
    Connection: 'close',
  };
}
