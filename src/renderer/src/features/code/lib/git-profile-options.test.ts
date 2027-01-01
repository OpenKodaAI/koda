import { describe, expect, it } from 'vitest';
import type { GitProfile } from '@/domain';
import { gitProfileChoice } from './git-profile-options';

const profile = (id: string, extra: Partial<GitProfile> = {}): GitProfile => ({
  id,
  label: id,
  provider: 'github',
  authorName: 'Maya Costa',
  authorEmail: 'maya@acme.dev',
  signing: { kind: 'none' },
  isDefault: false,
  ...extra,
});

const work = profile('work', { isDefault: true });
const client = profile('client', { provider: 'gitlab' });
const offline = profile('offline', { provider: 'local' });
const all = [work, client, offline];

describe('gitProfileChoice', () => {
  it('lists usable profiles first and explains the others', () => {
    const choice = gitProfileChoice(all, 'github', null);
    expect(choice.options.map((o) => o.profile.id)).toEqual(['work', 'offline', 'client']);
    expect(choice.options.map((o) => o.blocked)).toEqual([
      undefined,
      undefined,
      { provider: 'gitlab', host: 'github' },
    ]);
  });

  it('checks the default when the project follows it', () => {
    const choice = gitProfileChoice(all, 'github', null);
    expect(choice).toMatchObject({ value: 'work', inherited: true });
    expect(choice.options.filter((o) => o.checked).map((o) => o.profile.id)).toEqual(['work']);
  });

  it('checks the project pick, and falls back to the default when it is gone', () => {
    expect(gitProfileChoice(all, 'gitlab', 'client')).toMatchObject({
      value: 'client',
      inherited: false,
    });
    expect(gitProfileChoice(all, 'github', 'removed')).toMatchObject({
      value: 'work',
      inherited: true,
    });
  });

  it('R4052: checks nothing when the default belongs to another service', () => {
    const choice = gitProfileChoice(all, 'gitlab', null);
    expect(choice).toMatchObject({ value: '', inherited: true });
    expect(choice.options.some((o) => o.checked)).toBe(false);
  });

  it('accepts every profile on a local repository', () => {
    const choice = gitProfileChoice(all, 'local', null);
    expect(choice.options.every((o) => !o.blocked)).toBe(true);
  });

  it('is empty without profiles', () => {
    expect(gitProfileChoice([], 'github', null)).toEqual({
      options: [],
      value: '',
      inherited: true,
    });
  });
});
