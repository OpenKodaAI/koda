import { expect, it } from 'vitest';
import { isHostInstruction } from './m10-host-instructions';

it.each([
  ['/work/app', '/work/app/CLAUDE.md', true],
  ['/work/app', '/work/app/src/one.ts', false],
  ['/work/app', '/work/other/CLAUDE.md', false],
  ['C:\\work\\app', 'C:\\work\\app\\CLAUDE.md', true],
  ['C:\\work\\app', 'C:\\work\\app\\.claude\\skills\\a\\Skill.md', true],
  ['C:\\work\\app', 'C:\\work\\app\\src\\one.ts', false],
  ['C:\\work\\CLAUDE.md', 'C:\\work\\CLAUDE.md\\one.ts', false],
])('L09 §5.15: knows in %s whether %s tells an agent what to do', (root, path, is) => {
  expect(isHostInstruction(path, [root])).toBe(is);
});
