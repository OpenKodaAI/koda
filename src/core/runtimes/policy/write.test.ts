import { join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { expect, it, vi, onTestFinished } from 'vitest';
import { createEventStore } from '../../db';
import { migratedTestDb, seedToolRun } from '../../db/testing';
import { createGuardrailsPolicy, type RunPolicyFacts } from '../../guardrails';
import { createRedactor } from '../../secrets';
import { createLocalWorkspace, rootsGuard } from '../../workspace';
import type { ExternalStart } from '../ports';
import { createRuntimeMediation } from './mediation';

it('L05 AC 42, L09 AC 52 CLI consumer and L09 AC 80 file mark use the actual taint and scope stores', async () => {
  const t = migratedTestDb();
  onTestFinished(t.close);
  const run = seedToolRun(t),
    other = seedToolRun(t);
  const cwd = join(t.dir, 'output'),
    blocked = join(cwd, 'blocked');
  mkdirSync(cwd);
  const denylist = [blocked];
  const workspace = createLocalWorkspace({
    clock: t.clock,
    token: t.ids.ulid,
    trashDir: join(t.dir, 'trash'),
    sandbox: 'active',
    guard: rootsGuard({ readRoots: [cwd], writeRoots: [cwd], denylist }),
  });
  const initial: RunPolicyFacts = {
    ...run,
    rootRunId: run.runId,
    unattended: false,
    principal: 'local-desktop',
    instructionSource: 'owner',
    conversationMode: 'ask',
    agentMode: 'ask',
    agentMacValid: true,
    delegationCap: null,
    originModeCap: null,
    runtime: 'claude-cli',
    hostId: null,
    flags: { send: false, spend: false, delete: false, publish: false },
    restrictToOutputDir: true,
    outputDir: cwd,
    extraDirs: [],
    worktree: null,
    repoRoot: null,
    tempDir: null,
  };
  const { taint, guardrails } = createGuardrailsPolicy({
    ...t,
    events: createEventStore(t),
    redactor: createRedactor(),
    auditRetentionDays: () => 7,
    covered: {
      unlocked: () => false,
      verify: () => false,
      sign: vi.fn(),
      revoke: vi.fn(),
      apply: vi.fn(),
      prepare: vi.fn(),
    },
    machine: {
      home: t.dir,
      caseInsensitive: process.platform !== 'linux',
      denylist: () => denylist,
      vaultUnlocked: () => true,
    },
    env: {
      killEngaged: () => false,
      integrityCapped: () => false,
      storageFull: () => false,
      sandbox: () => ({
        required: true,
        active: true,
        allowUnsandboxed: false,
        acknowledged: true,
      }),
    },
    runs: {
      forRun: (id) => (id === initial.runId ? initial : null),
      forSession: (id) => (id === run.sessionId ? initial : null),
      agentRuntime: () => initial.runtime,
    },
    tools: { lookup: () => null },
    shellTarget: 'posix',
  });
  const ask = vi.fn(async () => true);
  const m = createRuntimeMediation({
    ...t,
    guardrails,
    taint,
    ask,
    audit: vi.fn(),
    active: () => true,
    definitions: () => [],
    run: vi.fn(),
    clientTool: vi.fn(),
    classes: () => undefined,
  });
  const signal = new AbortController().signal;
  const start: ExternalStart = {
    sessionId: run.sessionId,
    agentId: run.agentId,
    credentialId: null,
    installation: 'claude-cli',
    cwd,
    hostId: null,
    drive: 'local',
    workspace,
    model: { slug: 'test', effort: null },
    permissionMode: 'ask',
    instructions: '',
    bridge: null,
    signal,
  };
  const turn = { runId: run.runId, turnId: 'test', message: '', signal };
  t.db.write((tx) => taint.raise(run.sessionId, 'tainted', 'skill_external_edit', tx));
  expect(taint.state(other.sessionId)).toBe('clean');
  const write = (file_path: string) =>
    m.permission(
      start,
      turn,
      { pid: 2, tool: 'Write', callId: 'write', input: { file_path } },
      signal,
    );
  expect(await write(blocked)).toBe(false);
  expect(ask).not.toHaveBeenCalled();
  const path = join(cwd, 'report.md');
  expect(await write(path)).toBe(true);
  expect(ask).toHaveBeenCalledOnce();
  writeFileSync(path, 'reviewed');
  await m.finished(start, turn, 'write');
  const file = await workspace.read(path);
  expect(file).toBeTruthy();
  expect(taint.fileMarked(path, null, file?.sha256 ?? '')).toBe(true);
  expect(taint.fileMarked(path, null, '0'.repeat(64))).toBe(false);
});
