import type { Integration } from '@/domain';
import { deepLinkTarget, integrationHref } from './deep-link';

const integrations = [
  { id: 'github', accounts: [{ id: 'gh-acme' }, { id: 'gh-maya' }] },
  { id: 'gitlab', accounts: [] },
] as unknown as Integration[];

describe('integrations deep link', () => {
  it('builds the link', () => {
    expect(integrationHref('github', 'gh-acme')).toBe(
      '/integrations?integration=github&account=gh-acme',
    );
    expect(integrationHref('github')).toBe('/integrations?integration=github');
  });

  it('opens the detail with the account focused', () => {
    expect(deepLinkTarget(integrations, 'github', 'gh-maya')).toEqual({
      kind: 'drawer',
      integrationId: 'github',
      accountId: 'gh-maya',
    });
  });

  it('opens the detail alone when the account is gone', () => {
    expect(deepLinkTarget(integrations, 'github', 'gh-old')).toEqual({
      kind: 'drawer',
      integrationId: 'github',
      accountId: undefined,
    });
  });

  it('offers to connect an integration with no accounts left', () => {
    expect(deepLinkTarget(integrations, 'gitlab', 'gl-1')).toEqual({
      kind: 'connect',
      integrationId: 'gitlab',
    });
  });

  it('ignores unknown or missing integrations', () => {
    expect(deepLinkTarget(integrations, 'jira', null)).toBeNull();
    expect(deepLinkTarget(integrations, null, 'gh-acme')).toBeNull();
  });
});
