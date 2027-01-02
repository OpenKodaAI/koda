import { mkdirSync, realpathSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { onTestFinished, vi } from 'vitest';
import type { ProjectAccess, WorkingCopy } from '../../code';
import { KodaError } from '../../kernel';
import type { ExternalKind } from '../../runtimes';
import { skillDirectories } from '../../skills';
import type { AttachmentModel } from '../../uploads';
import { createLocalWorkspace, rootsGuard } from '../../workspace';
import * as guardrails from './guardrails';
import * as libraries from './libraries';
import { desktopFixture } from './m4-fixture';
import { ask, done } from './m4-proposal-fixture';

export const skillForm = {
  name: 'map-points',
  title: 'Map points',
  description: 'Use when mapping points.',
  instructions: 'Label the points.',
  files: [],
  tools: [],
};

// Substitute only the verified project lookup and engine scheduling. Composition and storage are real.
export async function fileDesktop(start: Parameters<typeof desktopFixture>[0]) {
  let checkout: WorkingCopy | undefined;
  let profile: AttachmentModel = { input: ['text'] };
  let trigger: (sessionId: string, messageId: string) => string | undefined = () => undefined;
  const sessionTarget: ProjectAccess['sessionTarget'] = (id) => {
    if (!checkout || checkout.worktreeId !== id) throw new KodaError('code.untrusted');
    return checkout;
  };
  const build = libraries.buildLibraries;
  const policy = guardrails.buildGuardrails;
  const setup = vi.spyOn(libraries, 'buildLibraries').mockImplementation((k, d) =>
    build(k, {
      ...d,
      sessionTarget,
      profileOf: () => profile,
      triggerSession: (_db, sessionId, messageId) => trigger(sessionId, messageId),
    }),
  );
  vi.spyOn(guardrails, 'buildGuardrails').mockImplementation((k, d) =>
    policy(k, { ...d, sessionTarget }),
  );
  onTestFinished(() => {
    vi.restoreAllMocks();
  });
  const t = await desktopFixture(start)();
  const current = () => {
    const call = setup.mock.calls.at(-1);
    const modules = setup.mock.results.at(-1);
    if (!call || modules?.type !== 'return') throw new Error('Missing libraries');
    const [k, d] = call;
    return { k, d, ...modules.value };
  };
  const { agent, conversationId } = await t.chat();
  mkdirSync(agent.storage.outputDir, { recursive: true });
  const outputDir = realpathSync.native(agent.storage.outputDir);
  const { k, d } = current();
  const taint = d.m3.guardrails.policy.taint;
  const agentId = agent.id;
  async function extra() {
    return (await t.client.conversations.create({ kind: 'session', agentIds: [agentId] })).value.id;
  }
  async function turn(
    conversation = conversationId,
    runtime: ExternalKind = 'codex',
    external = false,
  ) {
    const runId = await ask(t, conversation, [done]);
    const input = t.db
      .prepare<[string], { sessionId: string; messageId: string }>(
        'select session_id sessionId,input_message_id messageId from runs where id=?',
      )
      .get(runId);
    if (!input) throw new Error('Missing run');
    const { sessionId, messageId } = input;
    if (checkout)
      t.db
        .prepare('update conversations set worktree_id=? where id=?')
        .run(checkout.worktreeId, conversation);
    t.db
      .prepare("update runs set status='running',runtime=?,instruction_source=? where id=?")
      .run(runtime, external ? 'external' : 'owner', runId);
    const cwd = external
      ? join(outputDir, 'external', conversation)
      : (checkout?.root ?? outputDir);
    mkdirSync(cwd, { recursive: true });
    const roots = external || cwd === outputDir ? [cwd] : [cwd, outputDir];
    const workspace = createLocalWorkspace({
      guard: rootsGuard({ readRoots: roots, writeRoots: roots, denylist: [] }),
      clock: t.clock,
      token: () => k.ids.ulid(),
      trashDir: join(t.home, 'trash'),
      sandbox: 'active',
      review: d.m3.procs.files.review,
    });
    const opts = {
      sessionId,
      agentId,
      conversationId: conversation,
      external,
      cwd,
      workspace,
      writeRoots: roots,
      target: { runtime, hostId: null },
      valid: () => true,
      gitCommonDir: () => (checkout ? join(checkout.mainRoot, '.git') : undefined),
    };
    function pin() {
      t.db
        .prepare(
          "insert into runtime_sessions(session_id,agent_id,runtime,cwd,permission_mode,guarantee_level,created_at,updated_at) values (?,?,?,?,'ask','partial',1,1) on conflict(session_id,agent_id) do update set runtime=excluded.runtime,cwd=excluded.cwd",
        )
        .run(sessionId, agentId, runtime, cwd);
    }
    const complete = () => t.db.prepare("update runs set status='completed' where id=?").run(runId);
    const start = () => {
      const lease = current().runtimeFiles.lease(opts);
      pin();
      onTestFinished(async () => {
        await lease.release();
        complete();
      });
      return lease;
    };
    return { runId, sessionId, messageId, cwd, opts, pin, start, complete };
  }
  function link(worktreeId: string) {
    const mainRoot = join(realpathSync.native(t.home), 'main');
    const root = join(realpathSync.native(t.home), 'linked');
    mkdirSync(mainRoot);
    const { repoId } = t.db
      .prepare<[string, string], { repoId: string }>(
        'update worktrees set path=? where id=? returning repo_id repoId',
      )
      .get(root, worktreeId)!;
    checkout = { root, mainRoot, worktreeId, repoId, git: true, hostId: null, format: 'sha256' };
    return checkout;
  }
  return {
    t,
    k,
    d,
    current,
    agent,
    agentId,
    conversationId,
    outputDir,
    taint,
    turn,
    extra,
    link,
    handoff(resolve: typeof trigger) {
      trigger = resolve;
    },
    profile(next: AttachmentModel) {
      profile = next;
    },
    revoke() {
      checkout = undefined;
    },
  };
}

export const rootMoves = ['watched', 'unwatched', 'identity'] as const;

type RootMove = (typeof rootMoves)[number];
export function configureWatch(workspace: ReturnType<typeof createLocalWorkspace>, mode: RootMove) {
  if (mode === 'unwatched')
    vi.spyOn(workspace, 'watch').mockImplementation(() => {
      throw new Error('Watch unavailable');
    });
}

function moved(cwd: string, previous: string, mode: RootMove) {
  try {
    renameSync(cwd, previous);
    return true;
  } catch (error) {
    if (
      mode === 'watched' &&
      process.platform === 'win32' &&
      error instanceof Error &&
      'code' in error &&
      (error.code === 'EPERM' || error.code === 'EBUSY')
    )
      return false;
    throw error;
  }
}

export function replaceWorkingRoot(cwd: string, mode: RootMove) {
  const previous = cwd + '.old';
  if (mode !== 'identity' && moved(cwd, previous, mode)) {
    mkdirSync(cwd);
    return { previous, replacement: cwd };
  }
  // A native watcher can hold the parent on Windows. Change only the identity read for this root.
  const replacement = cwd + '.replacement';
  mkdirSync(replacement);
  const key = skillDirectories.key;
  if (key(cwd) === key(replacement)) throw new Error('Expected distinct directories');
  vi.spyOn(skillDirectories, 'key').mockImplementation((path) =>
    key(path === cwd ? replacement : path),
  );
  return { previous: cwd, replacement };
}
