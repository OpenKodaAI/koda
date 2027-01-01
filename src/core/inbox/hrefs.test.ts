import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { chatHref, taskHref } from './producers/keys';

const ROOT = resolve(import.meta.dirname, '../../..');
const FEATURES = join(ROOT, 'src/renderer/src/features');

/** The routes the window knows, read from where the features declare them. */
const routes = readdirSync(FEATURES).flatMap((feature) => {
  try {
    const source = readFileSync(join(FEATURES, feature, 'routes.tsx'), 'utf8');
    return [...source.matchAll(/path: '([^']+)'/g)].map(
      (match) => new RegExp(`^/${(match[1] ?? '').replace(/:[A-Za-z]+/g, '[^/]+')}$`),
    );
  } catch {
    return [];
  }
});

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') ? [path] : [];
  });
}

/** Every route the writers of inbox items spell out: the producers and the modules that add one. */
const written = sources(join(ROOT, 'src/core')).flatMap((path) => {
  const text = readFileSync(path, 'utf8');
  if (!path.includes(join('core', 'inbox')) && !/inbox[?!]?\.add\(/.test(text)) return [];
  return [...text.matchAll(/['"`](\/[a-z][^'"`\s]*)['"`]/g)].map(
    (match) =>
      (match[1] ?? '')
        .replace(/\$\{[^}]*\}/g, 'x')
        .replace(/\/$/, '/x')
        .split('?')[0],
  );
});

it('R4103: every route an inbox item can open exists in the window', () => {
  expect(routes.length).toBeGreaterThan(20);
  const hrefs = new Set([...written, chatHref('cnv_1', 'msg_1').split('?')[0], taskHref('tsk_1')]);
  expect(hrefs).toContain('/settings/safety');
  expect(hrefs).toContain('/agents/x');
  expect([...hrefs].filter((href) => !routes.some((route) => route.test(href ?? '')))).toEqual([]);
  expect(hrefs).toContain('/settings/hosts');
});
