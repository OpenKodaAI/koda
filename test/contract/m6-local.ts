import { expect } from 'vitest';
import type { KodaClient } from '@koda/contracts/rpc';
import type { KodaErrorCode } from '@koda/contracts/errors';
import { toKodaError } from '@koda/contracts/errors';
import type { ContractBackend } from './transport';
import { head, feedSince } from './behaviour-feed';
import { drivenAgent } from './seed';
import { addedPosition, demo } from './m6-demo';

export const unknown = '01JM0CK0000000000000000082';
const key = '01JM0CK0000000000000000083';
export async function refusal(call: Promise<unknown>, code: KodaErrorCode) {
  try {
    await call;
  } catch (error) {
    expect(toKodaError(error).code).toBe(code);
    return;
  }
  throw new Error('Expected ' + code);
}
const author = {
  provider: 'local',
  label: 'Personal',
  authorName: 'Local Author',
  authorEmail: 'author@example.test',
  signing: { kind: 'none' },
} as const;
async function profiles({ code }: KodaClient, repoId: string) {
  const created = await code.createGitProfile(author);
  const { id } = created.value;
  expect((await code.updateGitProfile({ id, patch: { label: 'Work' } })).value.label).toBe('Work');
  expect((await code.setDefaultGitProfile({ id })).value.find((p) => p.id === id)?.isDefault).toBe(
    true,
  );
  expect((await code.updateProject({ repoId, gitProfileId: id })).value.gitProfileId).toBe(id);
  expect((await code.listGitProfiles({})).usage[id]).toBe(1);
  const {
    value: { snapshotToken, movedRepoIds },
  } = await code.removeGitProfile({ id });
  expect(movedRepoIds).toContain(repoId);
  await code.restoreGitProfiles({ snapshotToken });
  expect((await code.getRepo({ repoId })).gitProfileId).toBe(id);
}
export async function registerProject(
  { client, files }: ContractBackend,
  names = ['.git/HEAD', 'note.txt', 'discard.txt'],
) {
  const { app, code } = client;
  const encoded = new TextEncoder();
  files?.offer({
    name: 'contract-repo',
    files: names.map((name) => ({
      name,
      bytes: encoded.encode('updated\n'),
    })),
  });
  expect((await code.listHosts({})).some((host) => host.kind === 'local')).toBe(true);
  const [path] = (await app.pickGrants({ kind: 'directory' })).value.grants;
  if (!path) throw new Error('Missing directory grant');
  const { value: repo } = await code.addProject({ path });
  return repo;
}
export async function changeProjectRoles(client: KodaClient) {
  const { code } = client;
  const agent = await drivenAgent(client);
  const { items } = await code.listRepos({});
  expect(items).toHaveLength(1);
  const [repo] = items;
  if (!repo) throw new Error('Missing registered project');
  const repoId = repo.id;
  const roles = { reviewerAgentId: agent.id, ciAgentId: agent.id };
  const start = await head(client);
  const assigned = await code.updateProject({ repoId, ...roles });
  expect(assigned.value).toMatchObject(roles);
  expect(await code.getRepo({ repoId })).toMatchObject(roles);
  expect(await feedSince(client, start)).toEqual([['repos', repoId]]);

  const before = await head(client);
  await refusal(
    code.updateProject({ repoId, reviewerAgentId: null, ciAgentId: 'agt_' + unknown }),
    'agent.not_found',
  );
  expect(await code.getRepo({ repoId })).toMatchObject(roles);
  expect(await feedSince(client, before)).toEqual([]);
  const cleared = await code.updateProject({ repoId, reviewerAgentId: null });
  expect(cleared.value.reviewerAgentId).toBeUndefined();
  const current = await code.getRepo({ repoId });
  expect(current.reviewerAgentId).toBeUndefined();
  expect(current.ciAgentId).toBe(agent.id);
  expect(await feedSince(client, before)).toEqual([['repos', repoId]]);
}

export async function setupProject(backend: ContractBackend) {
  const { client } = backend;
  const { code } = client;
  const repo = await registerProject(backend);
  const repoId = repo.id;
  expect((await code.listRepos({})).items.some((row) => row.id === repoId)).toBe(true);
  const worktreeId = repo.worktrees.find((t) => t.primary)?.id;
  if (!worktreeId) throw new Error('Missing primary checkout');
  const { preview } = await code.getRepo({ repoId, preview: true });
  if (!preview) throw new Error('Missing review');
  await refusal(code.trustProject({ repoId, reviewHash: '0'.repeat(64) }), 'code.hash_stale');
  expect((await code.trustProject({ repoId, reviewHash: preview.reviewHash })).value.trust).toBe(
    'trusted',
  );
  await code.confirmGitConfig({ repoId, gitConfigHash: preview.gitConfigHash });
  await profiles(client, repoId);
  await refusal(code.runWorktreeScript({ worktreeId, kind: 'setup' }), 'code.script_not_approved');
  await refusal(code.approveScripts({ repoId, setupHash: '0'.repeat(64) }), 'code.hash_stale');
  return { repoId, worktreeId };
}
/** L20 §5.3.1: the picked folder holds `note.txt` and no Git repository. */
export async function plainFolder(backend: ContractBackend) {
  const { code } = backend.client;
  const repo = await registerProject(backend, ['note.txt']);
  const repoId = repo.id;
  const worktreeId = repo.worktrees[0]?.id;
  if (!worktreeId) throw new Error('Missing primary checkout');
  expect(repo).toMatchObject({ git: false, trust: 'untrusted' });
  await refusal(code.sourceControl({ worktreeId }), 'git.not_a_repository');
  await refusal(code.fetch({ repoId }), 'git.not_a_repository');
  await refusal(code.createWorktree({ repoId, from: { ref: 'main' } }), 'git.not_a_repository');
  const { folder, preview } = await code.getRepo({ repoId, preview: true });
  expect(folder).toEqual({ contains: [], canStartGit: true });
  if (!preview) throw new Error('Missing review');
  await code.trustProject({ repoId, reviewHash: preview.reviewHash });
  const { value: started } = await code.startGit({ repoId });
  expect(started).toMatchObject({ id: repoId, trust: 'trusted' });
  expect(started.git).toBeUndefined();
  expect((await code.getRepo({ repoId })).folder).toBeUndefined();
  expect((await code.sourceControl({ worktreeId })).changes.map((c) => c.path)).toEqual([
    'note.txt',
  ]);
  // A second click finds the repository and makes nothing.
  expect((await code.startGit({ repoId })).value.id).toBe(repoId);
}
export async function changes({ client, name }: ContractBackend, worktreeId: string) {
  const { code } = client;
  const path = 'note.txt';
  const input = { worktreeId, paths: [path] };
  expect((await code.sourceControl({ worktreeId })).changes.map((c) => c.path)).toContain(path);
  await code.discard({ worktreeId, paths: ['discard.txt'] });
  await code.stash({ worktreeId, message: 'temporary' });
  expect((await code.stashList({ worktreeId }))[0]?.index).toBe(0);
  await code.stashPop({ worktreeId, index: 0 });
  await code.stage(input);
  const diff = await code.diff({ worktreeId, path, staged: true });
  expect(diff.hunks.length).toBeGreaterThan(0);
  await code.unstage(input);
  expect(
    (await code.sourceControl({ worktreeId })).changes.some((c) => c.path === path && !c.staged),
  ).toBe(true);
  const scope = worktreeId;
  const { value: note } = await code.addNote({
    scope,
    path,
    line: 1,
    side: 'new',
    body: 'Check this edit',
  });
  expect((await code.listNotes({ scope })).some((n) => n.id === note.id)).toBe(true);
  await refusal(code.sendNotes({ scope, noteIds: [note.id] }), 'code.no_session');
  await code.deleteNote({ id: note.id });
  expect(await code.listNotes({ scope })).toEqual([]);
  if (name === 'mock')
    expect((await code.openInEditor({ worktreeId, path })).value.revealed).toBe(false);
  else await refusal(code.openInEditor({ worktreeId, path: 'absent.txt' }), 'code.path_denied');
  await code.stage(input);
  const command = { worktreeId, idempotencyKey: key, message: 'Retain this edit' };
  const first = await code.commit(command);
  expect((await code.commit(command)).value.sha).toBe(first.value.sha);
  expect((await code.log({ worktreeId })).items[0]?.sha).toBe(first.value.sha);
  expect((await code.sourceControl({ worktreeId })).changes).toEqual([]);
  return first.value.sha;
}
export async function terminal({ code }: KodaClient, real: boolean) {
  const {
    value: { id },
  } = await code.createTerminal({ cols: 80, rows: 24 });
  const signal = AbortSignal.timeout(10000);
  const stream = await code.attachTerminal({ id }, { signal });
  const token = 'contract-echo';
  let output = '';
  try {
    await code.resizeTerminal({ id, cols: 100, rows: 30 });
    await code.renameTerminal({ id, title: 'Scripted echo' });
    expect((await code.listTerminals({})).find((t) => t.id === id)).toMatchObject({
      title: 'Scripted echo',
      cols: 100,
      rows: 30,
      state: 'running',
    });
    await code.writeTerminal({ id, data: token + '\r' });
    for await (const frame of stream) {
      if (frame.type === 'snapshot') output = frame.value.data;
      if (frame.type === 'items')
        for (const event of frame.items) if (event.kind === 'output') output += event.data;
      if (output.includes(real ? 'koda-echo:' + token : token)) break;
    }
    expect(output).toContain(real ? 'koda-echo:' + token : token);
    await code.killTerminal({ id });
    await expect
      .poll(async () => (await code.listTerminals({})).find((t) => t.id === id)?.state, {
        timeout: 5000,
      })
      .toBe('exited');
    const restarted = await code.restartTerminal({ id });
    expect(restarted.value).toMatchObject({
      id,
      kind: 'user',
      state: 'running',
      generation: restarted.changeSeq,
    });
  } finally {
    await code.closeTerminal({ id });
  }
  expect((await code.listTerminals({})).some((t) => t.id === id)).toBe(false);
}
export async function demoProject(backend: ContractBackend) {
  const { repoId, worktreeId } = await setupProject(backend);
  await changes(backend, worktreeId);
  const { code } = backend.client;
  const { value: tree } = await code.createWorktree({
    repoId,
    from: { ref: 'main' },
    name: 'review',
  });
  await code.removeWorktree({ worktreeId: tree.id });
  await code.removeProject({ repoId });
  expect((await code.listRepos({})).items).toHaveLength(0);
  await terminal(backend.client, false);
}
export async function demoScript(client: KodaClient) {
  const { code, repoId, worktreeId } = await demo(client);
  const { preview } = await code.getRepo({ repoId, preview: true });
  if (!preview?.setup) throw new Error('Missing demo setup');
  await code.approveScripts({ repoId, setupHash: preview.setup.hash });
  const {
    value: { terminalId },
  } = await code.runWorktreeScript({ worktreeId, kind: 'setup' });
  expect(
    (await code.listTerminals({ worktreeId })).find((t) => t.id === terminalId)?.exitCode,
  ).toBe(0);
  await code.fetch({ repoId });
  const { changes } = await code.sourceControl({ worktreeId });
  const change = changes.find((file) => file.added > 0);
  if (!change) throw new Error('Missing demo change');
  const diff = await code.diff({ worktreeId, path: change.path, staged: change.staged });
  const scope = worktreeId;
  const { value: note } = await code.addNote({
    scope,
    ...addedPosition(diff),
    body: 'Check the update',
  });
  expect((await code.sendNotes({ scope, noteIds: [note.id] })).value.sessionId).toMatch(/^ses_/);
  expect((await code.listNotes({ scope })).find((n) => n.id === note.id)?.sentToAgent).toBe(true);
}
