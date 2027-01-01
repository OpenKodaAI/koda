import { expect } from 'vitest';
import type { Approval } from '@koda/contracts/entities/approval';
import type { KodaClient } from '@koda/contracts/rpc';

/** L09 AC 16. The same public calls follow an offline expiry or a live timeout. */
export async function resolveExpired(
  client: KodaClient,
  approval: Approval,
  action: 'retry' | 'continueWithout',
) {
  const { id: approvalId, runId, stepId } = approval;
  if (!runId || !stepId) throw new Error('expected an approval for a tool call');
  const original = { approvalId };
  const read = () => client.runs.get({ id: runId });
  expect(await client.approvals.get(original)).toMatchObject({
    state: 'expired',
    resolutionReason: 'expired',
    answer: null,
  });
  expect(await read()).toMatchObject({ state: 'held', holdReason: 'approval-expired' });
  const needs = await client.needsYou.list({});
  expect(needs.items.find((row) => row.runId === runId)).toMatchObject({
    reason: 'expired',
    title: { key: 'inbox.approval_expired' },
  });
  await expect(
    client.approvals.answer({ ...original, answer: 'allow-once' }),
  ).rejects.toMatchObject({ code: 'approval.expired' });
  if (action === 'retry') {
    const { value: fresh } = await client.approvals.retry(original);
    if (!('id' in fresh)) throw new Error('expected a fresh approval');
    expect(fresh.id).not.toBe(approvalId);
    expect(fresh).toMatchObject({ runId, stepId, state: 'pending' });
    expect((await client.approvals.retry(original)).value).toEqual(fresh);
    const { items } = await client.approvals.list({ state: 'pending' });
    expect(items.filter((row) => row.runId === runId)).toEqual([fresh]);
    expect((await read()).state).toBe('waiting_approval');
    await expect(client.approvals.continueWithout(original)).rejects.toMatchObject({
      code: 'approval.not_expired',
    });
    await client.approvals.answer({ approvalId: fresh.id, answer: 'allow-once' });
  } else {
    expect((await client.approvals.continueWithout(original)).value).toEqual({ ok: true });
  }
  return async () => {
    expect((await read()).state).toBe('completed');
    expect(await client.toolCalls.get({ stepId })).toMatchObject({ status: 'denied' });
    const steps = (await read()).steps.filter((step) => step.kind === 'tool');
    expect(steps.map((step) => step.status)).toEqual(
      action === 'retry' ? ['denied', 'done'] : ['denied'],
    );
    expect((await client.approvals.get(original)).state).toBe('expired');
    await expect(client.approvals.retry(original)).rejects.toMatchObject({
      code: 'approval.not_expired',
    });
    expect((await client.needsYou.list({})).items.some((row) => row.runId === runId)).toBe(false);
  };
}
