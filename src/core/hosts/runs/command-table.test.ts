import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { sessionsMeta } from '@koda/contracts/rpc/sessions-meta';

/** They change nothing that a host has: one writes a file and one reads the log again. */
const HERE = new Set(['conversations.export', 'sessions.rebuildProjection']);

it('L24b AC 44: every command that writes a session says what it does to one of a host (§5.24)', () => {
  const file = new URL('../../../../docs/spec/logic/L24b-remote-hosts-ssh.md', import.meta.url);
  const text = readFileSync(file, 'utf8');
  const from = text.indexOf('\n### 5.24 ');
  const table = text.slice(from, text.indexOf('\n### 5.25 '));
  expect(from).toBeGreaterThan(0);
  const named = table
    .split('\n')
    .filter((line) => line.startsWith('|'))
    .flatMap((line) => [...(line.split('|')[1] ?? '').matchAll(/`([a-z]+\.[A-Za-z]+)`/g)])
    .map((match) => match[1]);
  const commands = Object.entries(sessionsMeta).flatMap(([name, { kind }]) =>
    kind === 'command' && !HERE.has(name) ? [name] : [],
  );
  expect(commands.length).toBeGreaterThan(10);
  expect(commands.filter((name) => !named.includes(name))).toEqual([]);
});
