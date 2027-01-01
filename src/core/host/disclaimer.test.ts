import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { tempDir } from '../kernel/testing';
import { disclaimer } from './disclaimer';

it('L23 AC 32: a Mac host has koda-disclaim beside its Node, and no other Core has one', () => {
  const { path, cleanup } = tempDir();
  onTestFinished(cleanup);
  const node = join(path, 'node');
  expect(disclaimer('darwin', node, false)).toEqual({});
  const file = join(path, 'koda-disclaim');
  writeFileSync(file, '');
  expect(disclaimer('darwin', node, false)).toEqual({ disclaim: file });
  expect(disclaimer('darwin', node, true)).toEqual({});
  expect(disclaimer('linux', node, false)).toEqual({});
});
