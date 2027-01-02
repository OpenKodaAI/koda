import { join } from 'node:path';
import { expect, it } from 'vitest';
import { migratedTestDb, seedToolRun, projectFixture } from '../../db/testing';
import { testPolicyDefaults } from './testing-policy';
import { createGuardrailsPolicy, type GuardrailsPolicy } from '../../guardrails';
import { createRedactor } from '../../secrets';
import { createEventStore } from '../../db';
import { late } from './late';
import { egressPolicyOf } from './m3-wiring';
import { runFactsOverDb } from './guardrails';
import type { Kernel } from './types';

it('L09 §5.9 / §5.11: run and session roots use the checked worktree and egress cannot cross projects', async ({
  onTestFinished,
}) => {
  const t = migratedTestDb();
  onTestFinished(() => t.close());
  const k = {
    ...{ db: t.db, config: { dataDir: t.dir } },
    runTemp: { of: (runId: string) => join('/tmp/koda-runs', runId) },
  } as unknown as Kernel;
  function bind() {
    const seed = seedToolRun(t);
    const worktreeId = projectFixture(t);
    const repoId = t.db.write(({ conn }) => {
      conn
        .prepare(
          "UPDATE conversations SET kind='session', worktree_id=? WHERE id=(select conversation_id from runs where id=?)",
        )
        .run(worktreeId, seed.runId);
      return conn
        .prepare('select repo_id from worktrees where id=?')
        .pluck()
        .get(worktreeId) as string;
    });
    return {
      ...seed,
      worktreeId,
      repoId,
      root: join(t.dir, worktreeId),
      mainRoot: join(t.dir, repoId),
      git: true,
      hostId: null,
      format: 'sha256' as const,
    };
  }
  const a = bind(),
    b = bind();
  const runs = runFactsOverDb(
    k,
    () => true,
    undefined,
    (id) => (id === a.worktreeId ? a : b),
  );
  expect(runs.forRun(a.runId)).toMatchObject({
    ...{ worktree: a.root, repoRoot: a.mainRoot },
    tempDir: join('/tmp/koda-runs', a.runId),
  });
  expect(runs.forSession(b.sessionId)).toMatchObject({ worktree: b.root, repoRoot: b.mainRoot });
  expect(() => runFactsOverDb(k).forRun(a.runId)).toThrow(
    expect.objectContaining({ code: 'code.worktree_not_found' }),
  );
  const g = createGuardrailsPolicy({
    db: t.db,
    feed: t.feed,
    clock: t.clock,
    ids: t.ids,
    events: createEventStore(t),
    redactor: createRedactor(),
    ...testPolicyDefaults(),
    runs,
    machine: { home: t.dir, caseInsensitive: false, denylist: () => [], vaultUnlocked: () => true },
    tools: { lookup: () => null },
    shellTarget: 'posix',
    auditRetentionDays: () => 90,
  });
  const target = 'docs.corp.example';
  const remote = 'source.corp.example';
  await g.egress.add(
    { host: target, class: 'fetch-only', scope: 'repo', scopeId: a.repoId },
    'local-desktop',
  );
  const policy = late<GuardrailsPolicy>('policy');
  policy.set(g);
  let live = true;
  const proxy = egressPolicyOf(
    k,
    policy,
    () => false,
    (id) =>
      live
        ? { ...(id === a.runId ? a : b), remoteHosts: id === a.runId ? [remote] : [] }
        : undefined,
  );
  function allowed({ runId, agentId }: typeof a, host = target) {
    return proxy.decide({ runId, agentId, host, port: 443 }).allow;
  }
  expect(allowed(a)).toBe(true);
  expect(allowed(b)).toBe(false);
  expect(allowed(a, remote)).toBe(true);
  expect(allowed(b, remote)).toBe(false);
  t.db.write(({ conn }) => conn.prepare('update runs set unattended=1 where id=?').run(a.runId));
  expect(allowed(a)).toBe(true);
  expect(allowed(a, remote)).toBe(false);
  live = false;
  expect(allowed(a)).toBe(false);
});
