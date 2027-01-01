import { expect, it, vi } from 'vitest';
import { installCrypto } from '../context/test-files';
import { pending, scriptedRead, section } from './test-document';

installCrypto();

it('L15 AC 16 validates before settling once and keeps submitted text out of the log', async () => {
  const t = await pending();
  const { mcp } = t.core.client;
  const invalid: Record<string, string | number | boolean>[] = [
    {},
    { section: '' },
    { section: 42 },
    { section, other: true },
  ];
  for (const values of invalid) {
    await expect(
      mcp.respondElicitation({ id: t.id, action: 'accept', values }),
    ).rejects.toMatchObject({ code: 'rpc.invalid_input' });
  }
  await expect(
    mcp.respondElicitation({ id: t.id, action: 'decline', values: { section } }),
  ).rejects.toMatchObject({ code: 'rpc.invalid_input' });
  await expect(
    t.core.connect().mcp.respondElicitation({ id: t.id, action: 'cancel' }),
  ).rejects.toMatchObject({ code: 'rpc.forbidden' });
  await expect(
    t.core.client.toolInputs.answer({
      requestId: t.card.id as `frm_${string}`,
      values: { section },
    }),
  ).rejects.toMatchObject({ code: 'tool.input_not_pending' });
  expect((await t.run()).state).toBe('waiting_input');
  const results = await Promise.allSettled([t.answer(), t.answer()]);
  expect(results).toMatchObject([
    { status: 'fulfilled', value: { value: { ok: true } } },
    { status: 'rejected', reason: { code: 'mcp.elicitation_expired' } },
  ]);
  await vi.advanceTimersByTimeAsync(610_000);
  expect((await t.run()).state).toBe('completed');
  expect(t.blocks()).toContainEqual({ ...t.card, submitted: true });
  expect(t.events().filter((e) => e.type.startsWith('input.'))).toMatchObject([
    { type: 'input.requested', payload: { kind: 'elicitation', requestId: t.id } },
    { type: 'input.answered', payload: { kind: 'elicitation', requestId: t.id } },
  ]);
  expect(
    JSON.stringify([t.events(), t.blocks(), t.recorded(), t.core.state.policy.audit]),
  ).not.toContain(section);
});

it.each(['cancel', 'decline'] as const)(
  'L15 AC 16 closes a form on %s without granting an app',
  async (action) => {
    const t = await pending();
    await t.core.client.settings.set({ key: 'labs.mcpApps', value: true });
    await t.core.client.mcp.respondElicitation({ id: t.id, action });
    await vi.advanceTimersByTimeAsync(2000);
    expect((await t.run()).state).toBe('completed');
    expect(t.blocks().some((b) => b.type === 'mcp-app')).toBe(false);
    expect(t.blocks().find((b) => b.type === 'form')).toMatchObject(
      action === 'cancel' ? { closedReason: 'cancelled' } : { submitted: true },
    );
    await expect(t.answer()).rejects.toMatchObject({ code: 'mcp.elicitation_expired' });
  },
);

it.each(['deadline', 'stop', 'restart', 'remove', 'disable', 'cancel-run'] as const)(
  'L15 AC 16 consumes a pending form on %s',
  async (mode) => {
    const t = await pending();
    const {
      client: { mcp, runs },
    } = t.core;
    const id = t.serverId;
    if (mode === 'deadline') await vi.advanceTimersByTimeAsync(600_000);
    if (mode === 'stop') await mcp.stop({ id });
    if (mode === 'restart') await mcp.restart({ id });
    if (mode === 'remove') await mcp.removeServer({ id });
    if (mode === 'disable')
      await mcp.setToolEnabled({ serverId: id, name: 'read_document', enabled: false });
    if (mode === 'cancel-run') await runs.stop({ runId: t.runId });
    await expect(t.answer()).rejects.toMatchObject({ code: 'mcp.elicitation_expired' });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(t.events().filter((e) => e.type === 'input.expired')).toHaveLength(1);
    expect(t.blocks().find((b) => b.type === 'form')).toMatchObject({ closedReason: 'expired' });
    const run = await t.run();
    expect(run.state).toBe(mode === 'cancel-run' ? 'cancelled' : 'completed');
    if (mode !== 'cancel-run')
      expect(run.steps.find((s) => s.kind === 'tool')).toMatchObject({
        status: 'failed',
        errorCode: 'mcp.elicitation_expired',
      });
  },
);

it('L15 AC 16 cannot attach an out-of-scope server to a model call', async () => {
  const t = await scriptedRead('other');
  expect(t.blocks().some((b) => b.type === 'form')).toBe(false);
  expect((await t.run()).steps.find((s) => s.kind === 'tool')?.status).toBe('denied');
});

it('L15 AC 16 expires a live question on kill and keeps the run paused until manual resume', async () => {
  const t = await pending();
  const { guardrails, runs } = t.core.client;
  await guardrails.engageKillSwitch({});
  await expect(t.answer()).rejects.toMatchObject({ code: 'mcp.elicitation_expired' });
  await guardrails.releaseKillSwitch({ confirm: true });
  await vi.advanceTimersByTimeAsync(5_000);
  expect((await t.run()).state).toBe('paused');
  await runs.resume({ runId: t.runId });
  await vi.advanceTimersByTimeAsync(5_000);
  expect((await t.run()).state).toBe('completed');
  expect(t.events().filter((e) => e.type === 'input.expired')).toHaveLength(1);
});
