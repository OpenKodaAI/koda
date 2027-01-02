import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { createEventStore, createKernelMeta } from '../../db';
import { KodaError } from '../../kernel';
import { createSecrets, liveCoveredEntries, type Secrets } from '../../secrets';
import { createRuntimePolicy, type PolicyFacts, runtimeRows, uncoveredRows } from './index';
const local = { principal: 'local-desktop', clientId: 'desktop' } as const;
const device = { principal: 'device:dev_external', clientId: 'device' } as const;
let t: ReturnType<typeof migratedTestDb>, secrets: Secrets;
let facts: PolicyFacts, policy: ReturnType<typeof createRuntimePolicy>;
const revoked = vi.fn();
beforeEach(async () => {
  t = migratedTestDb();
  const events = createEventStore(t);
  const meta = createKernelMeta(t);
  t.db.write((tx) => {
    meta.set(tx, 'instance.id', t.ids.ulid());
    meta.set(tx, 'data.epoch', t.ids.ulid());
  });
  secrets = createSecrets({
    ...t,
    events,
    meta,
    platform: 'linux',
    dataDir: t.dir,
    homeDir: async () => t.dir,
    keyWrapper: undefined,
    bridge: {
      call: async () => {
        throw new KodaError('core.no_host');
      },
    },
    scryptCost: { N: 1024, r: 8, p: 1 },
  });
  for (const entry of liveCoveredEntries('linux')) secrets.coveredRows.register(entry);
  await secrets.rowMac.start();
  await secrets.api.vaultSetup({ method: 'passphrase', passphrase: t.ids.ulid() }, local.principal);
  await secrets.rowMac.load();
  facts = {
    runtime: 'codex',
    agentId: t.ids.next('agt'),
    targetKey: 'local',
    mode: 'full-access',
    mediation: 'handler',
    sandboxed: false,
    systemLogin: false,
    bridge: true,
    reportsUsage: true,
    ackVersion: 1,
    externalAcks: [],
  };
  policy = createRuntimePolicy({
    ...t,
    events,
    platform: 'linux',
    rowMac: secrets.rowMac,
    resolve: () => facts,
    revoked,
  });
});
afterEach(() => {
  secrets.close();
  t.close();
});
function command() {
  return {
    target: { agentId: facts.agentId },
    rows: policy.view(facts).fullAccess.uncovered ?? [],
    ackVersion: 1,
  };
}
it('L05 AC 38 offers login capabilities independent of an agent without broadening accepted scope', async () => {
  const { agentId: _, externalAcks: __, ...target } = facts;
  const view = policy.view(facts);
  expect(policy.capabilities(target)).toEqual({
    enforcement: view.rows,
    fullAccess: { ackRequired: true, unenforced: view.fullAccess.unenforced },
  });
  await policy.service.acknowledgeFullAccess(command(), local);
  expect(policy.capabilities(target).fullAccess.ackRequired).toBe(false);
  expect(
    policy.capabilities({ ...target, targetKey: t.ids.next('hst') }).fullAccess.ackRequired,
  ).toBe(true);
});
it('L05 AC 38, L09 AC 34 computes each runtime column and the counted subset', () => {
  for (const [runtime, mediation, column] of [
    ['claude-cli', 'helper', 'MNNO NNMAANMMA'],
    ['claude-cli', 'none', 'NNNO NNNAANMMA'],
    ['codex', 'handler', 'NNNO NOAAANMMA'],
    ['copilot', 'handler', 'MNNN NNMAANMMA'],
    ['acp', 'acp', 'NNNN NNNAANMNA'],
  ] as const) {
    const f = { ...facts, runtime, mediation };
    expect(
      runtimeRows(f)
        .map((r) => r.level)
        .join(''),
    ).toBe(column.replace(' ', ''));
  }
  const claude = { ...facts, runtime: 'claude-cli', mediation: 'http-hook' } as const;
  expect(policy.view(claude).fullAccess.unenforced.map((row) => row.guardrail)).toEqual([
    'scope',
    'denylist',
    'koda_sandbox',
    'egress',
  ]);
  expect(runtimeRows({ ...facts, mode: 'plan' })[0]?.level).toBe('O');
  expect(runtimeRows({ ...facts, mode: 'ask' })[0]?.level).toBe('M');
  expect(runtimeRows({ ...facts, systemLogin: true })[11]?.level).toBe('N');
});
it('L05 AC 10, L05 AC 26, L05 AC 31, L05 AC 32, L09 AC 51 signs only current scope and caps on revocation and drift', async () => {
  const input = command();
  expect(policy.dispatch(facts)).toMatchObject({ mode: 'auto-edit', notEnforced: [] });
  await expect(policy.service.acknowledgeFullAccess(input, device)).rejects.toMatchObject({
    code: 'rpc.forbidden',
  });
  await expect(
    policy.service.acknowledgeFullAccess({ ...input, rows: input.rows.slice(1) }, local),
  ).rejects.toMatchObject({ code: 'runtime.ack_stale' });
  const {
    value: { ackId },
  } = await policy.service.acknowledgeFullAccess(input, local);
  expect(policy.dispatch(facts)).toMatchObject({
    mode: 'full-access',
    ackId,
    notEnforced: input.rows.map((r) => r.key),
  });
  expect(
    t.db.conn
      .prepare('select target_key,ack_source,allow_unsandboxed from unsandboxed_targets')
      .all(),
  ).toEqual([{ target_key: 'local', ack_source: ackId, allow_unsandboxed: 0 }]);
  // R5844: a person who is there accepted that taint is not enforced with Full access.
  expect(policy.dispatch(facts, { tainted: true })).toMatchObject({ mode: 'full-access', ackId });
  for (const cap of [{ unattended: true }, { tainted: true, unattended: true }])
    expect(policy.dispatch(facts, cap)).toMatchObject({ mode: 'ask', decides: 'auto-edit' });
  // It starts Codex so that it asks for everything. Koda still answers with Auto-edit.
  expect(policy.dispatch({ ...facts, mode: 'auto-edit' }, { tainted: true })).toMatchObject({
    mode: 'ask',
    decides: 'auto-edit',
  });
  expect(policy.dispatch({ ...facts, targetKey: t.ids.next('hst') }).mode).toBe('auto-edit');
  expect(policy.dispatch({ ...facts, ackVersion: 2 }).mode).toBe('auto-edit');
  await policy.service.revokeFullAccess({ runtime: facts.runtime }, device);
  expect(revoked).toHaveBeenCalledWith('codex', 'local');
  expect(policy.dispatch(facts)).toMatchObject({ mode: 'auto-edit', notEnforced: [] });
});
it('L05 AC 21, L05 AC 37 applies the no-helper cap and signs a difference only', async () => {
  facts = { ...facts, runtime: 'claude-cli', mediation: 'helper' };
  await policy.service.acknowledgeFullAccess(command(), local);
  facts = { ...facts, mediation: 'none', bridge: false };
  expect(command().rows.map((x) => x.key)).toEqual(['approval', 'taint', 'mcp']);
  expect(policy.dispatch(facts).mode).toBe('plan');
  await policy.service.acknowledgeFullAccess(command(), local);
  expect(policy.dispatch(facts).mode).toBe('full-access');
  expect(policy.dispatch(facts, { tainted: true }).mode).toBe('plan');
  t.db.conn.exec("update runtime_full_access_acks set mac='unsigned'");
  expect(policy.dispatch(facts).mode).toBe('plan');
});
it('L05 AC 39 checks external coverage separately each time', async () => {
  await policy.service.acknowledgeFullAccess(command(), local);
  expect(() => policy.dispatch(facts, { external: true })).toThrow(/runtime.blocked_by_policy/);
  facts.externalAcks = [
    {
      runtime: facts.runtime,
      targetKey: 'local',
      rows: ['scope', 'denylist'].map((key) => ({ key, letter: 'N' })),
    },
  ];
  expect(policy.dispatch(facts, { external: true }).mode).toBe('ask');
  expect(() =>
    policy.dispatch({ ...facts, targetKey: t.ids.next('hst') }, { external: true }),
  ).toThrow();
});
it('L05 AC 31 orders N above A and does not transfer consent between rows', () => {
  const n = { key: 'egress', letter: 'N' } as const,
    a = { key: 'egress', letter: 'A' } as const;
  expect(uncoveredRows([n], [a])).toEqual([n]);
  expect(uncoveredRows([a], [n])).toEqual([]);
});
it('L05 AC 31, L03 locked revocation narrows through the overlay', async () => {
  const {
    value: { ackId },
  } = await policy.service.acknowledgeFullAccess(command(), local);
  secrets.vault.close();
  await policy.service.revokeFullAccess({ runtime: facts.runtime }, device);
  expect(
    t.db.conn
      .prepare("select row_key from guardrail_narrowings where tbl='runtime_full_access_acks'")
      .pluck()
      .all(),
  ).toEqual([ackId]);
  expect(policy.dispatch(facts).mode).not.toBe('full-access');
  await expect(policy.service.acknowledgeFullAccess(command(), local)).rejects.toMatchObject({
    code: 'vault.locked',
  });
});
it('L05 AC 10 keeps observations visible for a fully verified column', () => {
  const improved = {
    ...facts,
    runtime: 'claude-cli',
    mediation: 'helper',
    sandboxed: true,
    verified: ['scope', 'denylist', 'egress'],
  } satisfies PolicyFacts;
  expect(policy.view(improved).fullAccess).toMatchObject({ ackRequired: false, unenforced: [] });
  expect(policy.dispatch(improved).notEnforced).toEqual([]);
  expect(policy.view(improved).rows.filter((row) => ['A', 'N'].includes(row.level))).toHaveLength(
    4,
  );
});
it('L05 AC 31 rejects agent or host mismatch and resolution drift while signing', async () => {
  const input = command();
  await expect(
    policy.service.acknowledgeFullAccess(
      { ...input, target: { agentId: t.ids.next('agt') } },
      local,
    ),
  ).rejects.toMatchObject({ code: 'runtime.ack_stale' });
  await expect(
    policy.service.acknowledgeFullAccess(
      { ...input, target: { ...input.target, hostId: t.ids.next('hst') } },
      local,
    ),
  ).rejects.toMatchObject({ code: 'runtime.ack_stale' });
  const pending = policy.service.acknowledgeFullAccess(input, local);
  facts = { ...facts, ackVersion: 2 };
  await expect(pending).rejects.toMatchObject({ code: 'runtime.ack_stale' });
  expect(t.db.conn.prepare('select count(*) from runtime_full_access_acks').pluck().get()).toBe(0);
});
it('L05 AC 31 carries the selected session through enforcement and rejects conflicting target facts', () => {
  const sessionId = t.ids.next('ses'),
    hostId = t.ids.next('hst');
  const resolve = vi.fn(() => ({ ...facts, targetKey: hostId }));
  const scoped = createRuntimePolicy({
    ...t,
    events: createEventStore(t),
    platform: 'linux',
    rowMac: secrets.rowMac,
    resolve,
    revoked,
  });
  expect(scoped.enforcement(facts.agentId, undefined, sessionId).target).toBe(hostId);
  expect(resolve).toHaveBeenCalledWith({ sessionId, agentId: facts.agentId });
  expect(() => scoped.enforcement(facts.agentId, 'hst_local', sessionId)).toThrow(
    /runtime.ack_stale/,
  );
});
it('L05 AC 31 signs sorted keys independently of input and previous coverage order', async () => {
  facts = { ...facts, runtime: 'claude-cli', mediation: 'helper' };
  const first = command();
  await policy.service.acknowledgeFullAccess({ ...first, rows: [...first.rows].reverse() }, local);
  facts = { ...facts, mediation: 'none', bridge: false };
  await policy.service.acknowledgeFullAccess(command(), local);
  const grants = t.db.conn.prepare('select rows_json from runtime_full_access_acks').all() as {
    rows_json: string;
  }[];
  expect(grants).toHaveLength(2);
  for (const { rows_json } of grants) {
    const rows = JSON.parse(rows_json) as { key: string }[];
    const keys = rows.map((r) => r.key);
    expect(keys).toEqual([...keys].sort());
  }
});
it('L05 AC 38 uses the disclosure keys of the letters table', () => {
  for (const { guardrail, level, noteKey } of runtimeRows(facts))
    expect(noteKey).toBe(`runtime.guarantee.${guardrail}.${level}`);
  expect(runtimeRows({ ...facts, systemLogin: true })[0]?.noteKey).toBe('own_config');
});
