import { matchRoutes } from 'react-router';
import { expect, it } from 'vitest';
import { settingsFeature } from '@/features/settings';
import { shellRoutes } from './registry';

const core = import.meta.glob<string>(
  [
    '../../../core/{inbox,notifications,api,integrations,mcp,guardrails,automations}/**/*.ts',
    '!**/*.test.ts',
  ],
  { query: '?raw', import: 'default', eager: true },
);

/** Every route that a writer of inbox items spells out, with a placeholder for each id. */
const written = [
  ...new Set(
    Object.entries(core).flatMap(([path, text]) => {
      const writes = /\/core\/(inbox|notifications)\//.test(path) || /inbox[?!]?\.add\(/.test(text);
      if (!writes) return [];
      return [...text.matchAll(/['"`](\/[a-z][^'"`\s]*)['"`]/g)].map((match) =>
        (match[1] ?? '').replace(/\$\{[^}]*\}/g, 'x').replace(/\/$/, '/x'),
      );
    }),
  ),
];

const SECTION = 'settings.section.';
const sections = (settingsFeature.commands ?? [])
  .filter((command) => command.id.startsWith(SECTION))
  .map((command) => command.id.slice(SECTION.length));

it('R4103: every link of an inbox item opens a screen that exists', () => {
  expect(written).toEqual(expect.arrayContaining(['/settings/safety', '/integrations']));
  const lost = written.filter((href) => {
    const last = matchRoutes(shellRoutes, href)?.at(-1);
    if (!last || last.route.path === '*') return true;
    // `settings/:section` matches anything, and an unknown section shows General.
    const section = /^\/settings\/([^?#]+)/.exec(href)?.[1];
    return section !== undefined && !sections.includes(section);
  });
  expect(lost).toEqual([]);
});
