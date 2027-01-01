import { expect, it } from 'vitest';
import { suggestName } from './names';

it('offers a name that no agent has, whatever its case', () => {
  const first = suggestName([], () => 0);
  expect(first).not.toBe('');
  const second = suggestName([first.toUpperCase()], () => 0);
  expect(second).not.toBe(first);
  const all: string[] = [];
  for (let name = first; name; name = suggestName(all, () => 0)) all.push(name);
  expect(suggestName(all)).toBe('');
  expect(new Set(all).size).toBe(all.length);
});
