import { expect, it } from 'vitest';
import { branchName, keysIn, namedTasks, ownerOf, TASKS_PER_PULL } from './names';

it('L17 §5.5: a branch name has the owner, the key and what fits of the title', () => {
  const name = (title: string, owner = 'ada', key_n = 21) => branchName({ key_n, title }, owner);
  expect(name('Fix the tap')).toBe('ada/koda-21-fix-the-tap');
  expect(name('Ação: não?')).toBe('ada/koda-21-acao-nao');
  expect(name('修理')).toBe('ada/koda-21');
  const long = name('Internationalisation of every single screen that the user can open');
  expect(long).toBe('ada/koda-21-internationalisation-of-every-single');
  expect(name('x'.repeat(200))).toBe('ada/koda-21');
  for (const cut of [name('Fix', 'a'.repeat(80), 123_456), name('a b c d e f'.repeat(9))]) {
    expect(cut.length).toBeLessThanOrEqual(48);
    expect(keysIn(cut)).toHaveLength(1);
  }
});

it('L17 §5.5: the owner is the assignee, then the prefix, then koda', () => {
  expect(ownerOf('Ada Löv', 'team/')).toBe('ada-lov');
  expect(ownerOf(undefined, 'team/')).toBe('team');
  expect(ownerOf('修', '')).toBe('koda');
});

it('L17 §5.5: a key stands alone, in any case, and each counts once', () => {
  expect(keysIn('KODA-7 koda-7, (Koda-8)/koda-9-x')).toEqual([7, 8, 9]);
  expect(keysIn('mykoda-1 koda-2x koda- koda_3 ékoda-4 koda-5é')).toEqual([]);
  const many = Array.from({ length: 9 }, (_, n) => `koda-${(n + 1).toString()}`).join(' ');
  expect(keysIn(many)).toHaveLength(TASKS_PER_PULL);
});

it('L17 §5.5: the first place that names a task wins', () => {
  const pull = { branch: 'x/koda-1', title: 'koda-2', body: 'koda-3' };
  expect(namedTasks(pull)).toEqual({ foundIn: 'branch', keys: [1] });
  expect(namedTasks({ ...pull, branch: 'x' })).toEqual({ foundIn: 'title', keys: [2] });
  expect(namedTasks({ branch: 'x', title: 'y', body: 'koda-3' })?.foundIn).toBe('body');
  expect(namedTasks({ branch: 'x', title: 'y', body: `${' '.repeat(4_096)}koda-3` })).toBe(
    undefined,
  );
});
