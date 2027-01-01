import { describe, expect, it } from 'vitest';
import type { GitProfile, Integration, IntegrationAccount, User } from '@/domain';
import {
  accountOptions,
  copyLabel,
  newProfileDraft,
  profileRows,
  profilesUsingAccount,
  removalPlan,
  removeTarget,
  suggestedEmail,
  toInput,
  withAccount,
} from './git-profile-view';

const user: User = { id: 'u', name: 'Ana Lima', email: 'ana@home.example', initials: 'AL' };

const account = (
  id: string,
  handle: string,
  extra: Partial<IntegrationAccount> = {},
): IntegrationAccount => ({
  id,
  name: id,
  handle,
  status: 'connected',
  connectedAt: '2026-01-01T00:00:00Z',
  agentIds: [],
  isDefault: false,
  ...extra,
});

const integration = (id: string, accounts: IntegrationAccount[]): Integration => ({
  id,
  name: id,
  brand: id,
  category: 'code',
  description: '',
  accounts,
  status: accounts.length ? 'connected' : 'available',
  scopes: [],
  agentIds: [],
});

const integrations = [
  integration('github', [
    account('gh-work', 'ana@work.example'),
    account('gh-me', '@ana', { isDefault: true }),
    account('gh-old', '@ana-old', { status: 'expired' }),
  ]),
  integration('gitlab', []),
];

const profile = (id: string, extra: Partial<GitProfile> = {}): GitProfile => ({
  id,
  label: id,
  provider: 'github',
  integrationId: 'github',
  accountId: 'gh-work',
  authorName: 'Ana Lima',
  authorEmail: 'ana@work.example',
  signing: { kind: 'none' },
  isDefault: false,
  ...extra,
});

describe('account options', () => {
  it('lists the service accounts default first, none for local or unconnected', () => {
    expect(accountOptions(integrations, 'github').map((a) => a.id)).toEqual([
      'gh-me',
      'gh-work',
      'gh-old',
    ]);
    expect(accountOptions(integrations, 'gitlab')).toEqual([]);
    expect(accountOptions(integrations, 'local')).toEqual([]);
    expect(accountOptions(undefined, 'github')).toEqual([]);
  });
});

describe('profile rows', () => {
  it('shows handle, usage and account problems', () => {
    const rows = profileRows(
      [
        profile('work', { handle: '@ana-work' }),
        profile('me', { accountId: 'gh-me' }),
        profile('old', { accountId: 'gh-old' }),
        profile('gone', { accountId: 'gh-removed' }),
        profile('box', { provider: 'local', integrationId: undefined, accountId: undefined }),
      ],
      integrations,
      { work: 2, me: 1 },
    );
    expect(rows.map((row) => [row.profile.id, row.handle, row.projects, row.problem])).toEqual([
      ['work', '@ana-work', 2, undefined],
      ['me', '@ana', 1, undefined],
      ['old', '@ana-old', 0, 'expired'],
      ['gone', undefined, 0, 'missing'],
      ['box', undefined, 0, undefined],
    ]);
  });

  it('reports no problem while integrations load', () => {
    expect(profileRows([profile('gone', { accountId: 'x' })], undefined, {})[0]?.problem).toBe(
      undefined,
    );
  });

  it('names the profiles behind an account', () => {
    const profiles = [profile('a'), profile('b', { accountId: 'gh-me' }), profile('c')];
    expect(profilesUsingAccount(profiles, 'github', 'gh-work')).toEqual(['a', 'c']);
    expect(profilesUsingAccount(profiles, 'gitlab', 'gh-work')).toEqual([]);
  });
});

describe('profile drafts', () => {
  it('starts on a service with accounts, prefilled from its default account and the user', () => {
    expect(newProfileDraft(integrations, user)).toMatchObject({
      label: '',
      provider: 'github',
      integrationId: 'github',
      accountId: 'gh-me',
      handle: '@ana',
      authorName: 'Ana Lima',
      authorEmail: 'ana@home.example',
    });
  });

  it('suggests the account email when the handle is one', () => {
    expect(suggestedEmail(account('x', 'ana@work.example'), user)).toBe('ana@work.example');
    expect(suggestedEmail(account('x', '@ana'), user)).toBe('ana@home.example');
    expect(suggestedEmail(undefined)).toBe('');
  });

  it('lets the email follow the account until the person types one', () => {
    const [me, work] = accountOptions(integrations, 'github');
    const draft = newProfileDraft(integrations, user);
    const moved = withAccount(draft, 'github', work, me, user);
    expect(moved).toMatchObject({ accountId: 'gh-work', authorEmail: 'ana@work.example' });
    expect(moved.handle).toBeUndefined();

    const typed = { ...moved, authorEmail: 'typed@x.example' };
    expect(withAccount(typed, 'github', me, work, user).authorEmail).toBe('typed@x.example');

    const local = withAccount(moved, 'local', undefined, work, user);
    expect(local).toMatchObject({
      provider: 'local',
      integrationId: undefined,
      accountId: undefined,
    });
    expect(local.authorEmail).toBe('ana@home.example');
  });

  it('keeps a handle while the account stays the same', () => {
    const draft = toInput(profile('work', { handle: '@ana-work' }));
    const [, work] = accountOptions(integrations, 'github');
    expect(withAccount(draft, 'github', work, work, user).handle).toBe('@ana-work');
  });

  it('names copies after the first free label', () => {
    expect(copyLabel('Work', ['Work'], 'copy')).toBe('Work copy');
    expect(copyLabel('Work', ['Work', 'work copy', 'Work copy 2'], 'copy')).toBe('Work copy 3');
  });
});

describe('removal', () => {
  const main = profile('main', { isDefault: true });
  const side = profile('side');
  const other = profile('other');
  const all = [main, side, other];

  it('asks where projects go, preselecting the default', () => {
    const plan = removalPlan(side, all, 2);
    expect(plan).toMatchObject({ asks: 'move', preselected: 'main' });
    expect(plan.targets.map((item) => item.id)).toEqual(['main', 'other']);
    // Moving to the default leaves the projects following it.
    expect(removeTarget(plan, 'main')).toBeUndefined();
    expect(removeTarget(plan, 'other')).toBe('other');
  });

  it('asks nothing for an unused profile', () => {
    const plan = removalPlan(side, all, 0);
    expect(plan.asks).toBe('none');
    expect(removeTarget(plan, 'other')).toBeUndefined();
  });

  it('asks for a new default when removing the default', () => {
    const plan = removalPlan(main, all, 0);
    expect(plan).toMatchObject({ asks: 'default', preselected: 'side' });
    expect(removeTarget(plan, 'other')).toBe('other');
  });

  it('has nothing to ask for the last profile', () => {
    expect(removalPlan(main, [main], 3)).toEqual({ targets: [], asks: 'none' });
  });
});
