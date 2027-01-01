import type * as NativePath from 'node:path';
import { posix, win32 } from 'node:path';
import { expect, it, vi } from 'vitest';
import { isInstruction } from './instruction-guard';
import { INSTRUCTION_PATHS } from './profile';
import { under } from './scan';

const host = vi.hoisted(() => ({ separator: '/' as '/' | '\\' }));
vi.mock('node:path', async (original) => ({
  ...(await original<typeof NativePath>()),
  get sep() {
    return host.separator;
  },
}));

it.each([
  ['Windows', win32, 'C:\\data'],
  ['POSIX', posix, '/data'],
] as const)(
  'L09 §5.10: %s inventories match instruction components inside the write root',
  (_, paths, volume) => {
    host.separator = paths.sep;
    const root = paths.join(volume, '.codex', 'project');
    const matches = (name: string) => isInstruction(paths.join(root, name), [root]);
    expect(under(paths.join(root, 'AGENTS.md'), [root])).toBe(true);
    for (const name of [
      ...INSTRUCTION_PATHS,
      'nested/Claude.MD',
      '.cursor/rules/guide.mdc',
      '.koda/skill-edits/.agents/koda-plan.external-1/SKILL.md',
      'nested/sKiLL.md',
      'skills/helper/run',
    ])
      expect(matches(name), name).toBe(true);
    for (const name of ['notes.md', 'AGENTS.md.txt', 'subskills/file', '.cursor/ruleset/file'])
      expect(matches(name), name).toBe(false);
    expect(isInstruction(paths.join(root + '-other', 'SKILL.md'), [root])).toBe(false);
    if (paths === posix) expect(matches('ordinary\\SKILL.md')).toBe(false);
  },
);
