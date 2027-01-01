import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { FRAME_PAGE, FRAME_PAGE_CSP, SHELL_CSP, answerHeaders } from './headers';

it('L24 §5.3: sends the policy of the desktop renderer, with the manifest and the frame page of a phone', () => {
  const source = readFileSync(new URL('../../main/protocol.ts', import.meta.url), 'utf8')
    // A checkout on Windows has other ends of a line.
    .replaceAll('\r\n', '\n');
  const list = /PRODUCTION_CSP = \[(.*?)\]/s.exec(source)?.[1] ?? '';
  const parts = [...list.matchAll(/"([^"]*)"|'([^']*)'(?=,\n)/g)].map((m) => m[1] ?? m[2] ?? '');
  expect(parts.length).toBeGreaterThan(8);
  const own = SHELL_CSP.split('; ').filter((part) => !parts.includes(part));
  expect(own).toEqual(["frame-src 'self'", "manifest-src 'self'"]);
  expect(SHELL_CSP.split('; ').filter((part) => parts.includes(part))).toEqual(
    parts.filter((part) => part !== 'frame-src koda-frame: koda-artifact:'),
  );
});

it('keeps the start page and the code page out of every cache', () => {
  const cache = (path: string) => answerHeaders({ secure: true, path })['Cache-Control'];
  expect([cache('/'), cache('/pair')]).toEqual(['no-store', 'no-store']);
  expect(cache('/assets/app-1234.js')).toContain('immutable');
  expect(cache('/sw.js')).toBe('no-cache');
  expect(answerHeaders({ secure: false })).not.toHaveProperty('Strict-Transport-Security');
});

it('L24 §5.12: only the frame page has inline scripts, and it has no network and no origin', () => {
  const page = answerHeaders({ secure: true, path: FRAME_PAGE });
  const shell = answerHeaders({ secure: true, path: '/' });
  expect(FRAME_PAGE).toBe('/frame.html');
  expect(page).toEqual({
    ...answerHeaders({ secure: true, path: '/sw.js' }),
    'X-Frame-Options': 'SAMEORIGIN',
    'Content-Security-Policy':
      "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; " +
      "style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; " +
      "connect-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'; " +
      "frame-ancestors 'self'",
  });
  expect(page['Content-Security-Policy']).toBe(FRAME_PAGE_CSP);
  expect(shell['X-Frame-Options']).toBe('DENY');
  expect(shell['Content-Security-Policy']).toContain("script-src 'self';");
  // The name as a part of another one is no frame page.
  for (const path of ['/x/frame.html', '/frame.html/', '/assets/frame.html'])
    expect(answerHeaders({ secure: true, path })['X-Frame-Options'], path).toBe('DENY');
});
