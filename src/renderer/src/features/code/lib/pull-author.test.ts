import type { GitProfile, Integration } from '@/domain';
import { loginOf, profileAccountFaces, pullAuthorName } from './pull-author';

const profile = (patch: Partial<GitProfile>): GitProfile => ({
  id: 'gp',
  label: 'Work',
  provider: 'github',
  integrationId: 'github',
  accountId: 'gh-work',
  handle: '@maya-acme',
  authorName: 'Maya Costa',
  authorEmail: 'maya@acme.dev',
  signing: { kind: 'none' },
  isDefault: true,
  ...patch,
});

describe('pull request author', () => {
  it('reads a login from a handle', () => {
    expect(loginOf('@maya-acme')).toBe('maya-acme');
    expect(loginOf(' maya.northwind ')).toBe('maya.northwind');
  });

  it('is the profile account, falling back to the user', () => {
    expect(pullAuthorName(profile({}), 'Maya')).toBe('maya-acme');
    expect(pullAuthorName(profile({ provider: 'local', handle: undefined }), 'Maya')).toBe('Maya');
    expect(pullAuthorName(profile({ handle: undefined }), 'Maya')).toBe('Maya');
    expect(pullAuthorName(profile({ handle: '@' }), 'Maya')).toBe('Maya');
    expect(pullAuthorName(undefined, 'Maya')).toBe('Maya');
  });

  it('maps profile logins to the account picture and the author initials', () => {
    const integrations = [
      {
        id: 'github',
        accounts: [{ id: 'gh-work', name: 'Acme', avatarUrl: 'https://img/acme.png' }],
      },
    ] as unknown as Integration[];
    const faces = profileAccountFaces(
      [
        profile({}),
        profile({ id: 'b', handle: '@Maya-Costa', accountId: 'gh-gone' }),
        profile({ id: 'c', provider: 'local', handle: undefined }),
      ],
      integrations,
    );
    expect(faces.get('maya-acme')).toEqual({
      name: 'Maya Costa',
      avatarUrl: 'https://img/acme.png',
    });
    expect(faces.get('maya-costa')).toEqual({ name: 'Maya Costa', avatarUrl: undefined });
    expect(faces.size).toBe(2);
  });
});
