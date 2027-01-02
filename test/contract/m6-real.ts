import { execFile } from 'node:child_process';
import { mkdir, realpath, rename, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { expect } from 'vitest';
import { AGENT_CLI_KINDS } from '@koda/contracts/providers/agent-clis';
import type { KodaClient } from '@koda/contracts/rpc';
import { headlessScenario } from './headless-scenario';
import { changes, plainFolder, refusal, setupProject, terminal, unknown } from './m6-local';
import type { ContractBackend } from './transport';

const execute = promisify(execFile);
type Format = 'sha1' | 'sha256';
export async function project(home: string, temp: string, format: Format) {
  const root = join(home, 'contract-repo');
  await mkdir(root);
  const config = join(temp, 'empty-config');
  await writeFile(config, '');
  const env = {
    PATH: process.env['PATH'] ?? '',
    HOME: home,
    USERPROFILE: home,
    TMPDIR: temp,
    TMP: temp,
    TEMP: temp,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: config,
    GIT_TERMINAL_PROMPT: '0',
    GIT_AUTHOR_NAME: 'Local Author',
    GIT_AUTHOR_EMAIL: 'author@example.test',
    GIT_COMMITTER_NAME: 'Local Author',
    GIT_COMMITTER_EMAIL: 'author@example.test',
  };
  const git = async (...args: string[]) =>
    (await execute('git', args, { cwd: root, env, timeout: 15000 })).stdout;
  await git('init', '--initial-branch=main', '--object-format=' + format);
  const files = ['note.txt', 'discard.txt'];
  for (const file of files) await writeFile(join(root, file), 'initial\n');
  await git('add', '--', ...files);
  await git('commit', '-m', 'Initial content');
  for (const file of files) await writeFile(join(root, file), 'updated\n');
  async function move() {
    const raw = await git('worktree', 'list', '--porcelain', '-z');
    const paths = raw
      .split('\0')
      .filter((s) => s.startsWith('worktree '))
      .map((s) => resolve(s.slice('worktree '.length)));
    const checkout = paths.find((p) => p !== root);
    if (
      paths.length !== 2 ||
      !paths.includes(root) ||
      !checkout ||
      !(await realpath(checkout)).startsWith(join(home, 'Koda', 'worktrees') + sep)
    )
      throw new Error('Unexpected checkout outside the fixture');
    await rename(checkout, join(temp, 'moved-checkout'));
  }
  return { git, move, root };
}
async function first<T>(open: Promise<AsyncIterable<T>>) {
  const iterator = (await open)[Symbol.asyncIterator]();
  try {
    return await iterator.next();
  } finally {
    await iterator.return?.();
  }
}
async function noAccount({ code }: KodaClient, repoId: string, worktreeId: string) {
  const subject = { repoId, number: 1 };
  const pipeline = { repoId, pipelineId: '1' };
  const expectedHeadSha = '1'.repeat(40);
  const unavailable = (p: Promise<unknown>) => refusal(p, 'forge.unavailable');
  expect(await code.forgeStatus({ repoId })).toMatchObject({ state: 'no-account' });
  await unavailable(code.refreshForge({ repoId }));
  await unavailable(code.listPulls({ repoId, state: 'open' }));
  await unavailable(code.getPull(subject));
  await unavailable(code.pullFiles(subject));
  await unavailable(code.pullDiff({ ...subject, path: 'note.txt' }));
  await unavailable(code.pullTimeline(subject));
  await unavailable(code.listIssues({ repoId, state: 'open' }));
  await unavailable(code.getIssue(subject));
  await unavailable(code.listPipelines({ repoId }));
  await unavailable(code.getPipeline(pipeline));
  await unavailable(code.createPull({ worktreeId, title: 'Review', body: 'Details' }));
  await unavailable(code.updatePull({ ...subject, ready: true }));
  await unavailable(code.submitReview({ ...subject, action: 'comment', body: 'Review' }));
  await unavailable(
    code.addReviewComment({ ...subject, body: 'Review', path: 'note.txt', line: 1, side: 'new' }),
  );
  await unavailable(code.replyThread({ ...subject, threadId: '1', body: 'Reply' }));
  await unavailable(code.resolveThread({ ...subject, threadId: '1', resolved: true }));
  await unavailable(code.sendCommentsToAgent({ ...subject, commentIds: ['1'] }));
  await unavailable(code.requestReview({ ...subject, reviewer: { login: 'reviewer' } }));
  await unavailable(code.merge({ ...subject, expectedHeadSha, method: 'squash' }));
  await unavailable(
    code.deleteMergedBranch({
      ...subject,
      expectedHeadSha,
      expectedSourceBranch: 'feature',
      acceptNonAtomicHead: true,
    }),
  );
  await unavailable(code.setAutoMerge({ ...subject, method: 'merge', enabled: true }));
  await unavailable(code.rerunChecks({ repoId, ids: ['1'] }));
  await unavailable(code.cancelPipeline(pipeline));
  await unavailable(code.dispatchWorkflow({ repoId, workflow: 'CI', ref: 'main' }));
  await unavailable(code.fixChecks({ ...subject, checkIds: ['1'] }));
  await unavailable(code.explainFailure(pipeline));
  await unavailable(first(code.jobLog({ repoId, jobId: '1' })));
  await refusal(first(code.explanation({ explanationId: 'pxp_' + unknown })), 'forge.not_found');
  await unavailable(code.assignIssue({ ...subject, agentId: 'agt_' + unknown }));
}
async function noVendor({ providers, runtimes }: KodaClient) {
  const credential = { credentialId: 'crd_' + unknown };
  expect((await runtimes.list({})).map((r) => r.kind)).toEqual(AGENT_CLI_KINDS);
  expect(await providers.subscriptionOptions({})).toHaveLength(AGENT_CLI_KINDS.length);
  await refusal(runtimes.detect({ kind: 'codex', hostId: 'hst_' + unknown }), 'host.offline');
  expect((await runtimes.detect({ kind: 'codex' })).value).toMatchObject([
    { kind: 'codex', installed: false, supported: false },
  ]);
  await refusal(runtimes.setPath({ kind: 'codex', path: 'Z'.repeat(22) }), 'path.grant_invalid');
  await refusal(runtimes.setFlag({ kind: 'codex', enabled: true }), 'runtime.disclosure_required');
  expect((await runtimes.setFlag({ kind: 'codex', enabled: false })).value.flagEnabled).toBe(false);
  await refusal(
    runtimes.addLogin({ runtime: 'codex', isolated: true }),
    'runtime.disclosure_required',
  );
  await refusal(runtimes.probe(credential), 'provider.not_found');
  await refusal(runtimes.signIn(credential), 'provider.not_found');
  await refusal(runtimes.capabilities(credential), 'provider.not_found');
  await refusal(runtimes.openInstaller({ kind: `acp:acp_${unknown}` }), 'runtime.no_installer');
  await refusal(
    runtimes.acknowledgeFullAccess({
      target: { agentId: 'agt_' + unknown },
      rows: [{ key: 'egress', letter: 'N' }],
      ackVersion: 1,
    }),
    'agent.not_found',
  );
  expect((await runtimes.revokeFullAccess({ runtime: 'codex' })).value.ok).toBe(true);
  // The test executable is reviewed as a file and never launched as a provider.
  const {
    value: { id, reviewHash },
  } = await runtimes.addAcpAgent({
    name: 'Local test peer',
    command: await realpath(process.execPath),
  });
  expect((await runtimes.list({})).find((row) => row.kind === 'acp:' + id)?.acpAgent?.trusted).toBe(
    false,
  );
  await refusal(runtimes.trustAcpAgent({ id, reviewHash: '0'.repeat(64) }), 'runtime.ack_stale');
  expect((await runtimes.trustAcpAgent({ id, reviewHash })).value.trusted).toBe(true);
}
export async function realTerminal() {
  const scenario = await headlessScenario();
  try {
    const { client } = await scenario.start(undefined, true);
    await client.vault.setup({ method: 'passphrase', passphrase: 'contract fixture only' });
    await terminal(client, true);
  } finally {
    await scenario.close();
  }
}

async function reviewedSetup(
  code: KodaClient['code'],
  root: string,
  repoId: string,
  worktreeId: string,
) {
  const dir = join(root, '.koda');
  await mkdir(dir, { recursive: true });
  const run = () => code.runWorktreeScript({ worktreeId, kind: 'setup' });
  const review = async () => (await code.getRepo({ repoId, preview: true })).preview?.setup;
  const terminals = async () =>
    (await code.listTerminals({ worktreeId })).filter((t) => t.kind === 'setup');
  let previous: string | undefined;
  for (const exitCode of [7, 0]) {
    const setup = ['exit ' + exitCode];
    await writeFile(join(dir, 'worktree.json'), JSON.stringify({ setup }));
    const current = await review();
    if (!current) throw new Error('Missing reviewed commands');
    expect(current).toMatchObject({ commands: setup, approved: false });
    if (previous)
      await refusal(code.approveScripts({ repoId, setupHash: previous }), 'code.hash_stale');
    const before = await terminals();
    await refusal(run(), 'code.script_not_approved');
    expect(await terminals()).toEqual(before);
    await code.approveScripts({ repoId, setupHash: current.hash });
    expect((await review())?.approved).toBe(true);
    const {
      value: { terminalId },
    } = await run();
    const after = await terminals();
    expect(after).toHaveLength(before.length + 1);
    expect(after.find((t) => t.id === terminalId)).toMatchObject({ state: 'exited', exitCode });
    const { worktrees } = await code.getRepo({ repoId });
    expect(worktrees.find((w) => w.id === worktreeId)).toMatchObject({
      state: 'ready',
      setupState: exitCode === 0 ? 'done' : 'failed',
    });
    await code.closeTerminal({ id: terminalId });
    previous = current.hash;
  }
}

export async function realFolder() {
  const scenario = await headlessScenario();
  try {
    const root = join(await realpath(scenario.dirs.home), 'contract-repo');
    await mkdir(root);
    await writeFile(join(root, 'note.txt'), 'updated\n');
    const { client, calls } = await scenario.start(undefined, true);
    await client.vault.setup({ method: 'passphrase', passphrase: 'contract fixture only' });
    await plainFolder({ name: 'real', client, calls, close: scenario.close });
  } finally {
    await scenario.close();
  }
}

export async function realCode(format: Format) {
  const scenario = await headlessScenario();
  try {
    const { dirs } = scenario;
    const { move, root } = await project(await realpath(dirs.home), dirs.temp, format);
    const { client, calls } = await scenario.start(undefined, true);
    await client.vault.setup({ method: 'passphrase', passphrase: 'contract fixture only' });
    const backend: ContractBackend = { name: 'real', client, calls, close: scenario.close };
    const { code } = client;
    const { repoId, worktreeId } = await setupProject(backend);
    expect((await code.getRepo({ repoId })).objectFormat).toBe(format);
    const sha = await changes(backend, worktreeId);
    expect(sha).toHaveLength(format === 'sha1' ? 40 : 64);
    await refusal(code.fetch({ repoId: 'rep_' + unknown }), 'code.repo_not_found');
    await refusal(
      code.push({ worktreeId: 'wtr_' + unknown, idempotencyKey: unknown }),
      'code.worktree_not_found',
    );
    const { value: tree } = await code.createWorktree({
      repoId,
      from: { ref: 'main' },
      name: 'review',
    });
    await move();
    expect((await code.getRepo({ repoId })).worktrees.find((w) => w.id === tree.id)?.state).toBe(
      'missing',
    );
    const restored = await code.createWorktree({ repoId, from: { missing: tree.id } });
    expect(restored.value).toMatchObject({ id: tree.id, branch: tree.branch, state: 'ready' });
    await code.removeWorktree({ worktreeId: tree.id });
    if (format === 'sha1') {
      await noAccount(client, repoId, worktreeId);
      await noVendor(client);
    }
    await reviewedSetup(code, root, repoId, worktreeId);
    await code.removeProject({ repoId });
    expect((await code.listRepos({})).items).toHaveLength(0);
  } finally {
    await scenario.close();
  }
}
