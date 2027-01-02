import { describe, expect, it } from 'vitest';
import {
  resolveMeta,
  type ProcedureAccess,
  type ProcedureKind,
  type ProcedureMeta,
} from '../procedure-meta';
import {
  PullSummarySchema,
  PullRequestSchema,
  PipelineSummarySchema,
  PipelineSchema,
} from '../entities/forge';
import { contract } from './index';
import { meta } from './meta';

it.each(['added', 'removed', 'filesChanged', 'commits'] as const)(
  'L20 §5.8: %s distinguishes a missing forge statistic from a measured zero',
  (field) => {
    for (const { shape } of [PullSummarySchema, PullRequestSchema]) {
      expect(shape[field].parse(null)).toBeNull();
      expect(shape[field].parse(0)).toBe(0);
      expect(shape[field].parse(4)).toBe(4);
      for (const invalid of [undefined, -1, 1.5, '0'])
        expect(shape[field].safeParse(invalid).success).toBe(false);
    }
  },
);

it('L20 §5.9: an unclassified pipeline trigger stays visible without impersonating a manual run', () => {
  for (const { shape } of [PipelineSummarySchema, PipelineSchema]) {
    expect(shape.trigger.parse('other')).toBe('other');
    expect(shape.trigger.parse('manual')).toBe('manual');
    expect(shape.trigger.safeParse('untrusted-input').success).toBe(false);
  }
});

it('L20 AC 15: pipeline attempt keys are optional SHA-256 digests in both outputs', () => {
  for (const { shape } of [PipelineSummarySchema, PipelineSchema]) {
    expect(shape.attemptKey.parse(undefined)).toBeUndefined();
    expect(shape.attemptKey.parse('a'.repeat(64))).toBe('a'.repeat(64));
    for (const raw of ['1', 'a'.repeat(63), 'z'.repeat(64), null])
      expect(shape.attemptKey.safeParse(raw).success).toBe(false);
  }
});

const all: Record<string, ProcedureMeta> = meta;
it('L05 §3.3 refreshes target capabilities after an agent edit or conversation handoff', () => {
  expect(all['runtimes.capabilities']?.topics?.({})).toEqual(
    expect.arrayContaining(['providers', 'agents', 'conversations', 'guardrails', 'settings']),
  );
});
it.each([
  ['listPulls', 'pulls'],
  ['getPull', 'pulls'],
  ['listIssues', 'issues'],
  ['listPipelines', 'pipelines'],
] as const)('L20 §3.1 refreshes %s after a forge cache write', (path, collection) => {
  expect(all['code.' + path]?.topics?.({ repoId: 'rep_test' })).toEqual(
    expect.arrayContaining(['repo:rep_test', 'integrations', 'git-profiles', collection]),
  );
});
const L = 'local-only';
const A = 'remote-with-approval';
const R = 'remote-allowed';
const groups: [ProcedureKind, ProcedureAccess, string][] = [
  [
    'query',
    R,
    `listHosts listRepos getRepo sourceControl diff log stashList listNotes listPulls getPull pullFiles pullDiff pullTimeline listIssues
 getIssue listPipelines getPipeline listTerminals listGitProfiles forgeStatus runtimes.list runtimes.capabilities`,
  ],
  ['query', L, 'providers.subscriptionOptions'],
  [
    'command',
    R,
    `fetch stage unstage addNote deleteNote sendNotes sendCommentsToAgent explainFailure refreshForge resizeTerminal
 renameTerminal closeTerminal runtimes.probe runtimes.revokeFullAccess`,
  ],
  [
    'command',
    A,
    `createWorktree removeWorktree runWorktreeScript discard commit stash stashPop push createPull updatePull submitReview
 addReviewComment replyThread resolveThread requestReview merge setAutoMerge rerunChecks cancelPipeline dispatchWorkflow
 fixChecks assignIssue killTerminal updateProject createTerminal restartTerminal writeTerminal`,
  ],
  [
    'command',
    L,
    `addProject startGit trustProject confirmGitConfig removeProject approveScripts openInEditor createGitProfile updateGitProfile
 setDefaultGitProfile removeGitProfile deleteMergedBranch restoreGitProfiles runtimes.detect runtimes.setPath runtimes.setFlag runtimes.addLogin
 runtimes.signIn runtimes.openInstaller runtimes.acknowledgeFullAccess runtimes.addAcpAgent runtimes.trustAcpAgent`,
  ],
  ['stream', R, 'attachTerminal jobLog explanation'],
];

const ulid = '01JF0000000000000000000000';
const id = 'trm_' + ulid;
const repoId = 'rep_' + ulid;
const device = 'device:dev_01JF0000000000000000000000' as const;
const rules = (name: string) =>
  resolveMeta(all['code.' + name] ?? { kind: 'query', since: '', access: L });
describe('Code and external runtimes at the RPC boundary', () => {
  it('bounds PostgreSQL settings, separates consent from secrets and refuses a different connector', () => {
    const parse = contract.integrations.startConnect['~orpc'].inputSchema;
    const pg = (postgres: unknown) => ({
      id: 'postgres',
      mode: { kind: 'add' },
      method: 'connection-string',
      input: { postgres },
    });
    for (const timeoutSeconds of [1, 300])
      expect(parse?.safeParse(pg({ timeoutSeconds })).success).toBe(true);
    const risk = { host: 'db.test', port: 5432, tls: 'require' };
    const approved = pg({ tls: 'require', risk });
    expect(parse?.safeParse(approved).success).toBe(true);
    for (const invalid of [
      pg({ timeoutSeconds: 0 }),
      pg({ timeoutSeconds: 301 }),
      pg({ timeoutSeconds: 1.3 }),
      pg({ url: 'private' }),
      pg({ tls: 'disable', risk }),
      pg({ tls: 'require', risk: { ...risk, host: 'user@db.test' } }),
      { ...approved, id: 'github' },
      { ...approved, method: 'token' },
    ]) {
      expect(parse?.safeParse(invalid).success).toBe(false);
    }
  });
  it('keeps L20 §3 and L05 §3.3 access explicit on all 89 paths', () => {
    const seen = new Set<string>();
    for (const [kind, access, names] of groups)
      for (const name of names.split(/\s+/)) {
        const path = name.includes('.') ? name : 'code.' + name;
        seen.add(path);
        const since = name === 'startGit' ? '0.12' : '0.7';
        expect(all[path], path).toMatchObject({ since, kind, access });
        expect(all[path]?.desktopApprovalOnly === true, path).toBe(
          ['createTerminal', 'restartTerminal', 'writeTerminal'].includes(name),
        );
      }
    expect(seen.size).toBe(89);
    expect(rules('attachTerminal').scope).toBe('observe');
    for (const name of ['sendNotes', 'sendCommentsToAgent', 'explainFailure'])
      expect(rules(name).scope).toBe('chat');
  });
  it('checks stored terminal identity and escalates preview and mixed project edits', () => {
    const close = rules('closeTerminal').accessFor;
    for (const stored of [undefined, { id, state: 'running' }, { id: 'other', state: 'exited' }])
      expect(close?.({ id }, stored, device)).toBe(A);
    expect(close?.({ id }, { id, state: 'exited' }, device)).toBe(R);
    const change = rules('updateProject').accessFor;
    expect(change?.({ repoId, gitProfileId: null }, undefined, device)).toBe(A);
    expect(change?.({ repoId, gitProfileId: null, remoteName: 'origin' }, undefined, device)).toBe(
      L,
    );
    const query = rules('getRepo').accessFor;
    expect(query?.({ repoId, preview: true }, undefined, device)).toBe(L);
    expect(query?.({ repoId }, undefined, device)).toBe(R);
  });
});
