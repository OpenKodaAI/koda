import type { KodaClient } from '@koda/contracts/rpc';
import { createHarness, fixtureId } from './test-harness';
import type { RepoDetails, PullRequestView } from '../code';

const id = fixtureId('rep', 'acme-web');
export const exampleRepo: RepoDetails = {
  id,
  name: 'web',
  owner: 'acme',
  host: 'github',
  hostId: fixtureId('hst', 'local'),
  defaultBranch: 'main',
  remoteName: 'origin',
  objectFormat: 'sha256',
  trust: 'trusted',
  forgeStatus: { state: 'ok' },
  worktrees: [
    {
      id: fixtureId('wtr', 'wt-checkout'),
      repoId: id,
      name: 'checkout',
      branch: 'test',
      baseBranch: 'main',
      primary: true,
      added: 1,
      removed: 2,
      status: 'idle',
      state: 'ready',
      setupState: 'none',
      sessionIds: [],
    },
  ],
};

/** Advertise only the test peer's additional procedures through the production loopback. */
export function codePeer(
  handlers: Partial<KodaClient['code']>,
  hosts: Partial<KodaClient['hosts']> = {},
) {
  return createHarness({
    target: 'web',
    client: ({ client }) => {
      const { system } = client;
      const extend = (current: string[]) => [
        ...new Set([
          ...current,
          ...Object.keys(handlers).map((name) => 'code.' + name + '@0.7'),
          ...Object.keys(hosts).map((name) => 'hosts.' + name + '@0.11'),
        ]),
      ];
      return {
        ...client,
        code: { ...client.code, ...handlers },
        hosts: { ...client.hosts, ...hosts },
        system: {
          ...system,
          hello: async (...args: Parameters<typeof system.hello>) => {
            const hello = await system.hello(...args);
            return { ...hello, capabilities: extend(hello.capabilities) };
          },
          boot: async (...args: Parameters<typeof system.boot>) => {
            const boot = await system.boot(...args);
            return {
              ...boot,
              hello: { ...boot.hello, capabilities: extend(boot.hello.capabilities) },
            };
          },
        },
      };
    },
  });
}

const time = '2026-12-12T00:00:00Z';
export const examplePull: PullRequestView = {
  repoId: exampleRepo.id,
  number: 42,
  title: 'Fix navigation',
  body: 'Change',
  state: 'open',
  author: { kind: 'human', name: 'Dev' },
  sourceBranch: 'topic',
  targetBranch: 'main',
  headSha: 'a'.repeat(64),
  added: null,
  removed: 0,
  filesChanged: null,
  commits: 1,
  labels: [],
  reviewers: [],
  reviewDecision: 'approved',
  mergeable: 'clean',
  checks: [],
  comments: [],
  createdAt: time,
  updatedAt: time,
};
