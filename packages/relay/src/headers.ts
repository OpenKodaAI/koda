/** The headers of every answer: the ones of the Core for the same shell (L24 §5.3 rule 4, §5.8). */

/** `src/core/remote/relay/relay-headers.test.ts` compares both with the Core's. */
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

const START_PAGES: readonly (string | undefined)[] = [undefined, '/', '/pair'];

/** `path` is the one inside the room, and only of an answer that has a file. */
export function answerHeaders(path?: string): Record<string, string> {
  const framed = path === FRAME_PAGE;
  return {
    'Content-Security-Policy': framed ? FRAME_PAGE_CSP : SHELL_CSP,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': framed ? 'SAMEORIGIN' : 'DENY',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': path?.startsWith('/assets/')
      ? 'public, max-age=31536000, immutable'
      : START_PAGES.includes(path)
        ? 'no-store'
        : 'no-cache',
    'Strict-Transport-Security': 'max-age=31536000',
    // One connection, one answer: nothing waits here for a second request.
    Connection: 'close',
  };
}
