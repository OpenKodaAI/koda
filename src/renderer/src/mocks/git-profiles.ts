import type { GitProfile } from '@/domain';

/** The user's Git profiles. Accounts match the connected GitHub and GitLab integrations. */
export const gitProfiles: GitProfile[] = [
  {
    id: 'gp-acme',
    label: 'Acme — work',
    provider: 'github',
    integrationId: 'github',
    accountId: 'gh-acme',
    handle: '@maya-acme',
    authorName: 'Maya Costa',
    authorEmail: 'maya@acme.dev',
    signing: { kind: 'ssh', key: 'SHA256:u4Zt…9kQ1' },
    isDefault: true,
  },
  {
    id: 'gp-personal',
    label: 'Personal',
    provider: 'github',
    integrationId: 'github',
    accountId: 'gh-maya',
    handle: '@maya-costa',
    authorName: 'Maya Costa',
    authorEmail: 'maya@hey.example',
    signing: { kind: 'none' },
    isDefault: false,
  },
  {
    id: 'gp-northwind',
    label: 'Northwind — client',
    provider: 'gitlab',
    integrationId: 'gitlab',
    accountId: 'gl-northwind',
    handle: '@maya.northwind',
    authorName: 'Maya Costa',
    authorEmail: 'maya.costa@northwind.example',
    signing: { kind: 'gpg', key: '3AA5 C343 7156 7BD2' },
    isDefault: false,
  },
];
