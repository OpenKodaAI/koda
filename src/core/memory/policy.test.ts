import { proposalFixture, caller } from './testing';
import { day } from './spaces';
import { it, expect, afterEach, vi } from 'vitest';
import { migratedTestDb, seedToolRun } from '../db/testing';
import { createGuardrailsPolicy, type RunPolicyFacts } from '../guardrails';
import { createRedactor } from '../secrets';

const clean: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const f of clean.splice(0).reverse()) await f();
});

function setup() {
  const t = migratedTestDb(),
    run = seedToolRun(t);
  const h = proposalFixture(t, run, clean);
  const facts = (): RunPolicyFacts => ({
    ...run,
    rootRunId: run.runId,
    unattended: false,
    principal: 'local-desktop',
    instructionSource: 'owner',
    conversationMode: 'full-access',
    agentMode: 'full-access',
    agentMacValid: true,
    delegationCap: null,
    originModeCap: null,
    runtime: 'native',
    hostId: null,
    flags: { send: true, spend: true, delete: true, publish: true },
    restrictToOutputDir: true,
    outputDir: t.dir,
    extraDirs: [],
    worktree: null,
    repoRoot: null,
    tempDir: null,
  });
  const g = createGuardrailsPolicy({
    ...h.d,
    redactor: createRedactor(),
    covered: {
      unlocked: () => true,
      prepare: async () => null,
      sign: () => 'fixture',
      verify: () => true,
      apply: vi.fn(),
      revoke: vi.fn(),
    },
    machine: { home: t.dir, caseInsensitive: false, denylist: () => [], vaultUnlocked: () => true },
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
    runs: { forRun: facts, forSession: facts, agentRuntime: () => 'native' },
    tools: {
      lookup: (name) =>
        name === 'remember'
          ? { classes: ['write'], dynamicClasses: false, persistence: 'memory' }
          : { classes: ['execute'], dynamicClasses: false },
    },
    shellTarget: 'posix',
    auditRetentionDays: () => 90,
  });
  h.d.taint = g.taint;
  t.db.conn.exec("UPDATE runs SET permission_mode='full-access'");
  const decide = (toolName: string) =>
    g.guardrails.decide({
      ...run,
      stepId: t.ids.next('stp'),
      toolName,
      classes: toolName === 'remember' ? ['write'] : ['execute'],
      argsDigest: 'd'.repeat(64),
      args: {},
    });
  return { ...h, g, decide };
}
it('L09 AC 21: knowledge exposure gates remember without tainting execute', async () => {
  const h = setup();
  h.t.db.write((tx) => h.g.taint.raise(h.run.sessionId, 'exposed', 'knowledge', tx));
  expect(h.decide('remember').reasonCodes).toContain('tainted_persistent');
  expect(h.decide('run_tests').reasonCodes).not.toContain('tainted_persistent');
  expect((await h.remember()).status).toBe('pending_approval');
  expect(h.g.taint.state(h.run.sessionId)).toBe('exposed');
});
it('L09 AC 50: a signed allow rule does not authorize pinning or an external instruction', async () => {
  const h = setup();
  await h.g.rules.create(
    { effect: 'allow', matcher: { kind: 'tool' }, toolName: 'remember' },
    'local-desktop',
  );
  expect(h.decide('remember').decision).toBe('allow');
  expect((await h.remember({ pin: true })).status).toBe('pending_approval');
  expect(h.last().reasonCodes).toEqual(['pin_request']);
  h.t.db.conn.exec("UPDATE runs SET instruction_source='external'");
  expect((await h.remember({ title: 'outside' })).status).toBe('pending_approval');
  expect(h.last().details.external).toBe(true);
});
it('L11 AC 4: an unattended expiry rejects the pending card and never activates on replay', async () => {
  const h = setup();
  h.t.db.conn.exec('UPDATE runs SET unattended=1');
  h.approvals.start();
  const r = await h.remember({ pin: true });
  h.t.clock.advance(day);
  expect(h.last().state).toBe('expired');
  expect(
    h.t.db.conn.prepare('SELECT status FROM memories WHERE id=?').pluck().get(r.memory_id),
  ).toBe('rejected');
  expect(h.appendBlock).toHaveBeenLastCalledWith(
    expect.anything(),
    expect.objectContaining({ status: 'rejected' }),
  );
});
it('L11 AC 4: disabling memory during approval rejects the pending write permanently', async () => {
  const h = setup();
  const r = await h.remember({ pin: true });
  h.t.db.conn.exec('UPDATE agents SET memory_enabled=0');
  await h.answer();
  expect(
    h.t.db.conn.prepare('SELECT status FROM memories WHERE id=?').pluck().get(r.memory_id),
  ).toBe('rejected');
});
it('L11 AC 4: editing a proposal replaces its approval and refuses the stale answer', async () => {
  const h = setup();
  const r = await h.remember({ pin: true });
  const stale = h.last().id;
  await h.library.update({ id: r.memory_id, patch: { title: 'edited' } }, caller);
  expect(h.last().id).not.toBe(stale);
  expect(h.appendBlock).toHaveBeenLastCalledWith(
    expect.anything(),
    expect.objectContaining({
      status: 'pending',
      approvalId: h.last().id,
      replacesApprovalId: stale,
    }),
  );
  expect(h.last().details.rows).toContainEqual({
    labelKey: 'approval.memory.title',
    value: 'edited',
  });
  await expect(
    h.approvals.answer({ approvalId: stale, answer: 'allow-once' }, caller.principal),
  ).rejects.toBeDefined();
  expect((await h.get(r.memory_id)).status).toBe('pending');
  await h.answer();
  expect(await h.get(r.memory_id)).toMatchObject({
    title: 'edited',
    status: 'active',
    pinned: true,
  });
});

it('L11 §5.3: editing a tainted proposal preserves its origin and blocks automatic deletion after approval', async () => {
  const h = setup();
  h.t.db.conn.exec("UPDATE runs SET instruction_source='external'");
  const { memory_id: id } = await h.remember();
  await h.library.update({ id, patch: { title: 'my own note' } }, caller);
  await h.answer();
  h.t.db.conn.exec("UPDATE runs SET instruction_source='owner'");
  const result = await h.writes.forget({ memory_id: id }, h.context());
  expect(result.status).toBe('pending_approval');
  expect(h.last().reasonCodes).toContain('protected_record');
  expect(await h.get(id)).toMatchObject({
    status: 'active',
    tainted: true,
    source: 'user',
    title: 'my own note',
  });
});

it('L11 §4.1: a failed card settlement rolls back the deletion and decision together', async () => {
  const h = setup();
  const { memory_id: id } = await h.remember({ pin: true });
  const approvalId = h.last().id;
  h.appendBlock.mockImplementationOnce(() => {
    throw new Error('card write failed');
  });
  const remove = () => h.library.delete({ ids: [id] }, caller);
  expect(remove).toThrow('card write failed');
  expect(h.last()).toMatchObject({ id: approvalId, state: 'pending' });
  expect(await h.get(id)).toMatchObject({ status: 'pending' });
  await remove();
  expect(h.last()).toMatchObject({
    id: approvalId,
    state: 'cancelled',
    resolutionReason: 'superseded',
  });
  expect(h.appendBlock).toHaveBeenLastCalledWith(
    expect.anything(),
    expect.objectContaining({
      memoryId: id,
      approvalId,
      status: 'rejected',
    }),
  );
});
