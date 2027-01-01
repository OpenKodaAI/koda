import { tokenAccount } from './m5-grants-fixture';
import {
  host,
  pinned,
  branch,
  wire,
  repositories,
  api,
  type Peer,
  type Exec,
  type Format,
} from './m6-native-gitlab-fixture';
import { realpath } from 'node:fs/promises';
import { expect, it, onTestFinished, vi } from 'vitest';
import { assertCanaryFreeSync, makeCanary } from '../../../../test/canaries';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import * as codeModule from '../../code';
import { tempDir } from '../../kernel/testing';
import * as testing from '../testing';
import { desktopFixture, turn, type Desktop } from './m4-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));
const id = 'gitlab';
async function isolatedDesktop(token: string, format: Format, steps: string[]) {
  const gitHome = tempDir('koda-test-home-');
  onTestFinished(gitHome.cleanup);
  const home = await realpath(gitHome.path);
  const open = testing.openTestCore;
  const transport = api(token, format, steps);
  const boot = vi.spyOn(testing, 'openTestCore').mockImplementation((config, dir, options) =>
    open(config, dir, {
      ...options,
      connections: { transport },
      ports: {
        ...options?.ports,
        network: {
          ...options?.ports?.network,
          resolver: async (name) => (name === host ? [pinned] : []),
        },
      },
    }),
  );
  onTestFinished(() => {
    boot.mockRestore();
  });
  const gitTarget: { transfer?: Exec } = {};
  const create = codeModule.createProjectGit;
  const git = vi.spyOn(codeModule, 'createProjectGit').mockImplementation((d) => {
    if (d.hostId !== undefined) throw new Error('Expected a local Git workspace');
    const { workspace } = d;
    return create({
      ...d,
      env: {
        HOME: home,
        USERPROFILE: home,
        XDG_CONFIG_HOME: home,
        PATH: d.env.PATH,
        SystemRoot: d.env.SystemRoot,
      },
      workspace: {
        target: workspace.target,
        platform: workspace.platform,
        async exec(file, argv, options) {
          if (file !== 'git') throw new Error('Unexpected executable');
          if (options.env.GIT_ALLOW_PROTOCOL === '') {
            expect(options.env.GIT_CONFIG_NOSYSTEM).toBe('1');
            return workspace.exec(file, argv, options);
          }
          if (!gitTarget.transfer) throw new Error('Unexpected Git transport');
          return gitTarget.transfer(file, argv, options);
        },
      },
    });
  });
  onTestFinished(() => {
    git.mockRestore();
  });
  const t = await desktop();
  expect(boot).toHaveBeenCalled();
  expect(git).toHaveBeenCalled();
  const peer = await repositories(t.home, format);
  gitTarget.transfer = wire(peer, token, steps);
  return { t, peer };
}

async function bind(t: Desktop, token: string, peer: Peer) {
  const { integrations, agents, conversations, guardrails, code } = t.client;
  const accountId = await tokenAccount(t, id, token);
  const { agent } = await t.chat();
  const agentId = agent.id;
  await guardrails.setAllowUnsandboxed({ value: true, acknowledge: true });
  await agents.update({
    id: agentId,
    rev: agent.rev,
    patch: { permissions: { mode: 'full-access', canSendMessages: true, canPublish: true } },
  });
  await guardrails.addEgressHost({ host, class: 'write-capable', scope: 'global' });
  await integrations.setScopeEnabled({ id, scopeId: 'write_repository', enabled: true });
  await integrations.setAgentAccess({ id, agentId, access: 'write', askFirst: true });
  await integrations.setAccountAgents({ id, accountId, agentIds: [agentId] });
  const { value: profile } = await code.createGitProfile({
    label: 'Test',
    provider: id,
    accountId,
    authorName: 'Tester',
    authorEmail: 'test@example.invalid',
    signing: { kind: 'none' },
  });
  const { value: repo } = await code.addProject({ path: await t.grant(peer.root, 'directory') });
  const repoId = repo.id;
  await code.updateProject({ repoId, gitProfileId: profile.id });
  const { preview } = await code.getRepo({ repoId, preview: true });
  if (!preview) throw new Error('Missing project review');
  const { value: trusted } = await code.trustProject({ repoId, reviewHash: preview.reviewHash });
  const worktreeId = trusted.worktrees.find((w) => w.primary)?.id;
  if (!worktreeId) throw new Error('Missing primary checkout');
  const {
    value: { id: conversationId },
  } = await conversations.create({ kind: 'session', agentIds: [agentId], worktreeId });
  await conversations.update({ id: conversationId, permissionMode: 'full-access' });
  return { conversationId, repoId };
}

it.each(['sha1', 'sha256'] as const)(
  'L08 AC 23, L16 AC 18, L16 AC 27, L20 AC 45: publish a reviewed %s HEAD once through the GitLab tool',
  async (format) => {
    const token = makeCanary();
    const steps: string[] = [];
    const { t, peer } = await isolatedDesktop(token, format, steps);
    const { conversationId, repoId } = await bind(t, token, peer);
    const { sessions, approvals } = t.client;
    const args = { project: 4, repoId, branch, sha: peer.sha };
    await t.load([
      turn([{ toolCall: { name: 'gitlab__push_branch', args } }]),
      turn([{ text: 'done' }]),
    ]);
    const {
      value: { runId },
    } = await sessions.send({
      conversationId,
      text: 'Push the reviewed branch',
      delivery: 'queue',
      uploadIds: [],
    });
    await t.waitForRun(runId, 'waiting_approval');
    const pending = (await approvals.list({ state: 'pending' })).items.find(
      (v) => v.runId === runId,
    );
    if (!pending) throw new Error('Missing permission request');
    expect(steps).toEqual([]);
    expect(await peer.tip()).toBe(peer.before);
    await approvals.answer({ approvalId: pending.id, answer: 'allow-once' });
    await t.waitForRun(runId);
    expect(steps).toEqual(['project', 'branch', 'ls-remote', 'push']);
    expect(await peer.tip()).toBe(peer.sha);
    expect(t.db.prepare('select status from tool_calls where run_id=?').pluck().all(runId)).toEqual(
      ['done'],
    );
    assertCanaryFreeSync({
      markers: [token],
      payloads: [
        await t.calls(),
        t.db.prepare('select * from integration_activity').all(),
        t.db.prepare('select * from tool_calls').all(),
        t.db.prepare('select blocks from messages').all(),
        t.db.prepare('select payload from events').all(),
        t.db.prepare('select payload from session_events').all(),
      ],
    });
  },
  60_000,
);
