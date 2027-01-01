import { expect } from 'vitest';
import type { KodaClient } from '@koda/contracts/rpc';
import { ENFORCEMENT_MATRIX } from '@koda/contracts/entities/runtime';

/** The isolated CLI starts without a vault. Widening a covered row needs a signing key. */
export async function preparePolicyVault(client: KodaClient): Promise<void> {
  if ((await client.vault.status({})).state === 'uninitialized') {
    await client.vault.setup({ method: 'passphrase', passphrase: 'contract workspace only' });
  }
  expect((await client.vault.status({})).state).toBe('unlocked');
}

/** L09 §3. Change covered rows through the public commands and verify their read models. */
export async function checkPolicy(client: KodaClient, nativeAgentId?: string): Promise<void> {
  const { guardrails } = client;
  await preparePolicyVault(client);
  const agent = (await client.agents.list({})).items.find(
    (a) => !nativeAgentId || a.id === nativeAgentId,
  );
  if (!agent) throw new Error('the team has an agent');
  const agentId = agent.id;
  const enforcement = await guardrails.enforcement({ agentId });
  expect(enforcement.runtime).toBe('native');
  expect(enforcement.rows).toEqual(ENFORCEMENT_MATRIX.native);

  const rule = { effect: 'ask', matcher: { kind: 'host', host: 'example.test' }, agentId } as const;
  const { value } = await guardrails.createRule({ rule });
  expect(value).toMatchObject({ ...rule, source: 'settings', status: 'active' });
  const ruleId = value.id;
  expect((await guardrails.rules({ agentId })).items).toContainEqual(value);
  const updated = await guardrails.updateRule({ ruleId, rule: { enabled: false } });
  expect(updated.value).toMatchObject({ id: ruleId, enabled: false });
  await expect(guardrails.confirmRule({ ruleId, accept: true })).rejects.toMatchObject({
    code: 'rule.not_pending',
  });
  await guardrails.deleteRule({ ruleId });
  expect((await guardrails.rules({ agentId })).items.some((row) => row.id === ruleId)).toBe(false);

  const host = {
    host: 'EXAMPLE.test.',
    class: 'fetch-only',
    scope: 'agent',
    scopeId: agentId,
  } as const;
  await guardrails.addEgressHost(host);
  const filter = { scope: host.scope, scopeId: agentId };
  expect((await guardrails.egress(filter)).items).toContainEqual(
    expect.objectContaining({ ...host, host: 'example.test', source: 'user' }),
  );
  await guardrails.removeEgressHost(host);
  expect((await guardrails.egress(filter)).items).toEqual([]);

  const daily = { agentId, scope: 'agent-day', limitMicroUsd: 3_000_000 } as const;
  const budget = (await guardrails.setBudget(daily)).value;
  expect(budget).toMatchObject({ ...daily, seeded: false });
  expect((await guardrails.budgets({ agentId })).map((row) => row.id)).toContain(budget.id);
  await guardrails.removeBudget({ budgetId: budget.id });
  expect((await guardrails.budgets({ agentId })).map((row) => row.id)).not.toContain(budget.id);
  await guardrails.setLimits({ repeatedCallResults: 2 });
  expect((await guardrails.state({})).limits.repeatedCallResults).toBe(2);
  await guardrails.setAllowUnsandboxed({ value: false });
  expect((await guardrails.reviewIntegrity({ reviewed: true })).value.integrity.reviewPending).toBe(
    false,
  );
  await guardrails.clearFileTaint({ path: '/tmp/contract-only' });
  expect((await guardrails.audit({ agentId })).items).toBeInstanceOf(Array);
  await expect(
    guardrails.explain({
      sessionId: 'ses_01JM0CK0000000000000000099',
      toolName: 'read_file',
      args: {},
    }),
  ).rejects.toMatchObject({ code: 'session.not_found' });
}
