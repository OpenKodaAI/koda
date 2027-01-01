import { describe, expect, it } from 'vitest';
import type { GitProfile } from '@/domain';
import {
  profileFields,
  authorLine,
  isCompatible,
  profileUsage,
  profilesForHost,
  resolveRepoProfile,
  validateProfile,
  type GitProfileInput,
} from './index';

const input = (label: string, extra: Partial<GitProfileInput> = {}): GitProfileInput => ({
  label,
  provider: 'github',
  integrationId: 'github',
  accountId: 'acc',
  authorName: 'Maya Costa',
  authorEmail: 'maya@acme.dev',
  signing: { kind: 'none' },
  ...extra,
});

const profile = (id: string, extra: Partial<GitProfile> = {}): GitProfile => ({
  ...input(id),
  id,
  isDefault: false,
  ...extra,
});

const work = profile('work', { isDefault: true });
const personal = profile('personal');
const client = profile('client', { provider: 'gitlab' });
const all = [work, personal, client];

describe('git profile rules', () => {
  it('uses the project pick when it exists, else the default', () => {
    expect(resolveRepoProfile(all, 'client')).toEqual({ profile: client, inherited: false });
    expect(resolveRepoProfile(all, null)).toEqual({ profile: work, inherited: true });
    expect(resolveRepoProfile(all, 'gone')).toEqual({ profile: work, inherited: true });
    expect(resolveRepoProfile([], 'work').profile).toBeUndefined();
  });

  it('R4052: does not lend the default to a project on another service', () => {
    expect(resolveRepoProfile(all, null, 'gitlab')).toEqual({
      profile: undefined,
      inherited: true,
    });
    expect(resolveRepoProfile(all, null, 'local').profile).toBe(work);
    expect(resolveRepoProfile(all, 'work', 'gitlab')).toEqual({ profile: work, inherited: false });
  });

  it('matches profiles to hosts and lists usable ones first', () => {
    expect(isCompatible('github', 'github')).toBe(true);
    expect(isCompatible('gitlab', 'github')).toBe(false);
    expect(isCompatible('local', 'gitlab')).toBe(true);
    expect(isCompatible('bitbucket', 'local')).toBe(true);
    expect(profilesForHost(all, 'gitlab').map((item) => item.id)).toEqual([
      'client',
      'work',
      'personal',
    ]);
  });

  it('counts projects per profile, including the ones on the default', () => {
    const repos = [
      { id: 'a', host: 'gitlab' as const },
      { id: 'b', host: 'github' as const },
      { id: 'c', host: 'local' as const },
      { id: 'd', host: 'bitbucket' as const },
    ];
    expect(profileUsage(all, repos, { a: 'client', b: null })).toEqual({
      work: 2,
      personal: 0,
      client: 1,
    });
  });

  it('validates what a profile needs', () => {
    expect(validateProfile(input('Work'))).toEqual([]);
    expect(validateProfile(input(' work '), [{ label: 'Work' }])).toEqual(['label-taken']);
    expect(
      validateProfile(
        input('', {
          authorName: ' ',
          authorEmail: 'nope',
          accountId: undefined,
          signing: { kind: 'ssh' },
        }),
      ),
    ).toEqual(['label', 'name', 'email', 'account', 'key']);
    expect(validateProfile(input('Local', { provider: 'local', accountId: undefined }))).toEqual(
      [],
    );
  });

  it('writes the author as git does', () => {
    expect(authorLine(work)).toBe('Maya Costa <maya@acme.dev>');
  });
});

it('L20 AC 6: sends the selected author and signing reference without account metadata', () => {
  const fields = profileFields({ ...input('Work'), handle: '@author' });
  expect(fields).toEqual({
    label: 'Work',
    provider: 'github',
    authorName: 'Maya Costa',
    authorEmail: 'maya@acme.dev',
    accountId: 'acc',
    signing: { kind: 'none' },
  });
  expect(profileFields(input('Local', { provider: 'local' }))).not.toHaveProperty('accountId');
});
