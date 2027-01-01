import { join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { checkoutFixture } from '../../../../test/fixtures/git';
import { tempDir } from '../../kernel/testing';
import * as processes from '../../processes';
import { desktopFixture, turn } from './m4-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));

function observe(socket: string) {
  const seen: string[] = [];
  const create = processes.createProcesses;
  const factory = vi.spyOn(processes, 'createProcesses').mockImplementation((deps) => {
    const area = create(deps);
    const spawn = area.spawner.spawn.bind(area.spawner);
    area.spawner.spawn = async (request) => {
      const fetch = request.owner === 'git' && request.args.includes('fetch');
      if (!fetch) {
        if (request.owner === 'tool' || request.owner === 'git') {
          expect(Object.keys(request.env)).not.toContain('SSH_AUTH_SOCK');
          expect(Object.keys(request.env)).not.toContain('GIT_SSH_COMMAND');
        }
        if (request.owner === 'tool') seen.push('shell:' + request.runId);
        return spawn(request);
      }
      expect(request.command).toBe('git');
      expect(request.env.GIT_ALLOW_PROTOCOL).toBe('ssh');
      seen.push('fetch');
      // Keep process registration and environment checks. Only replace the wire operation.
      return spawn({
        ...request,
        command: process.execPath,
        args: [
          '-e',
          [
            'const ok = process.env.SSH_AUTH_SOCK === process.argv[1]',
            "  && process.env.GIT_SSH_COMMAND === 'ssh -o BatchMode=yes'",
            'process.exitCode = ok ? 0 : 1',
          ].join('\n'),
          socket,
        ],
      });
    };
    return area;
  });
  onTestFinished(() => {
    factory.mockRestore();
  });
  return { factory, seen };
}

it('L03 AC 25: an SSH fetch and the approved shell of the active project run receive separate environments', async () => {
  const dir = tempDir();
  onTestFinished(dir.cleanup);
  const socket = join(dir.path, 'synthetic.sock');
  vi.stubEnv('SSH_AUTH_SOCK', socket);
  vi.stubEnv('GIT_SSH_COMMAND', 'synthetic-parent');
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const { factory, seen } = observe(socket);
  const app = await desktop(undefined, process.platform);
  expect(factory).toHaveBeenCalled();
  const { code, guardrails, conversations, sessions, approvals } = app.client;
  const { root, git } = await checkoutFixture(app.home, 'sha1');
  await git('remote', 'add', 'origin', 'git@forge.invalid:org/repo');
  const { value: repo } = await code.addProject({ path: await app.grant(root, 'directory') });
  const repoId = repo.id;
  const { preview } = await code.getRepo({ repoId, preview: true });
  if (!preview) throw new Error('Missing review');
  const { value } = await code.trustProject({ repoId, reviewHash: preview.reviewHash });
  const worktreeId = value.worktrees.find((w) => w.primary)?.id;
  if (!worktreeId) throw new Error('Missing primary checkout');
  const { agent } = await app.chat();
  const {
    value: { id: conversationId },
  } = await conversations.create({ kind: 'session', agentIds: [agent.id], worktreeId });
  await guardrails.setAllowUnsandboxed({ value: true, acknowledge: true });
  const command =
    process.platform === 'win32'
      ? "if ((Test-Path Env:SSH_AUTH_SOCK) -or (Test-Path Env:GIT_SSH_COMMAND)) { exit 1 }; Write-Output 'isolated'"
      : '[ -z "${SSH_AUTH_SOCK+x}${GIT_SSH_COMMAND+x}" ] && printf \'isolated\\n\'';
  await app.load([
    turn([{ toolCall: { name: 'shell', args: { command } } }]),
    turn([{ text: 'done' }]),
  ]);
  const {
    value: { runId },
  } = await sessions.send({
    conversationId,
    text: 'Check isolation',
    delivery: 'queue',
    uploadIds: [],
  });
  await app.waitForRun(runId, 'waiting_approval');
  const pending = (await approvals.list({ state: 'pending' })).items.find((p) => p.runId === runId);
  if (!pending) throw new Error('Missing permission request');
  expect(pending.kind).toBe('tool');
  await code.fetch({ repoId });
  expect(seen).toEqual(['fetch']);
  await approvals.answer({ approvalId: pending.id, answer: 'allow-once' });
  await app.waitForRun(runId);
  expect(seen).toEqual(['fetch', 'shell:' + runId]);
  const row = app.db
    .prepare("select status,result_preview from tool_calls where run_id=? and tool_name='shell'")
    .get(runId);
  expect(row).toMatchObject({
    status: 'done',
    result_preview: expect.stringContaining('isolated'),
  });
  expect(row).toMatchObject({ result_preview: expect.stringContaining('[exit code: 0]') });
});
