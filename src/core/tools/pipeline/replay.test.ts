import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { RUN_AGAIN_REFUSED_LABEL } from './conclude';
import { toolHarness } from '../testing/harness';
import { fakeSealer } from '../testing/ports';
import { testSpecs } from '../testing/specs';

/**
 * adv-m3 round 2 tools N7: `run_again`, Retry and a resumed approval replay the exact validated
 * args of the call — never the redacted `args_json` (or `{truncated:true}` above 64 KB) — sealed
 * under the vault and bound to the step; a replay that cannot read them is refused with a
 * catalogued code and the user is asked again (happened / skip still offered).
 */

let t: MigratedTestDb;
beforeEach(() => {
  t = migratedTestDb();
});
afterEach(() => t.close());

const TOKEN = 'abcdefghijklmnopqrstuvwxyz0123456789ABCD';
const CURL = `curl -H "Authorization: Bearer ${TOKEN}" https://api.example.test/deploy`;
const HUGE = `printf '${'x'.repeat(70_000)}'`;

function setup(withSealer = true) {
  const s = testSpecs();
  const sealing = fakeSealer();
  const h = toolHarness(t, {
    specs: [s.send, s.write],
    ...(withSealer ? { sealer: sealing.sealer } : {}),
  });
  return { s, h, sealing };
}

/** A send call started, then quit: it is `unknown` with its exact args kept. */
async function unknownCall(ctx: ReturnType<typeof setup>, id: string) {
  const ac = new AbortController();
  const call = ctx.h.call('fake_send', { id });
  const run = ctx.h.pipeline.run(call, ac.signal);
  await vi.waitFor(() => expect(ctx.s.spy.calls.length).toBeGreaterThan(0));
  ac.abort('quit');
  expect(await run).toMatchObject({ status: 'unknown' });
  ctx.s.spy.calls.length = 0;
  ctx.s.spy.release.length = 0;
  return call;
}

/** The engine's copy of a recorded call: what `args_json` holds (redacted or truncated). */
function storedArgs(ctx: ReturnType<typeof setup>, stepId: string): Record<string, unknown> {
  return JSON.parse(String(ctx.h.row(stepId)?.args_json)) as Record<string, unknown>;
}

const sealedRows = () =>
  t.db.conn.prepare('select step_id, sealed from tool_call_sealed_args').all() as {
    step_id: string;
    sealed: Buffer;
  }[];

describe('run_again replays the exact args (adv-m3 round 2 tools N7)', () => {
  it('a curl with an Authorization header: stored redacted, sealed, replayed exactly', async () => {
    const ctx = setup();
    const call = await unknownCall(ctx, CURL);
    const stored = String(ctx.h.row(call.stepId)?.args_json);
    expect(stored).not.toContain(TOKEN);
    expect(stored).toContain('[redacted:authorization]');
    // Sealed, never in the clear.
    const sealed = sealedRows();
    expect(sealed.map((r) => r.step_id)).toEqual([call.stepId]);
    expect(sealed[0]?.sealed.toString('latin1')).not.toContain(TOKEN);
    expect(ctx.h.approvals.raised.at(-1)?.options).toEqual(['happened', 'run_again', 'skip']);

    // The engine hands back the redacted copy; the pipeline replays the recorded call.
    const again = ctx.h.pipeline.runAgain(
      { ...call, args: storedArgs(ctx, call.stepId) },
      new AbortController().signal,
    );
    await vi.waitFor(() => expect(ctx.s.spy.calls).toHaveLength(1));
    expect(ctx.s.spy.calls[0]).toEqual({ name: 'fake_send', id: CURL });
    ctx.s.spy.release.forEach((r) => r());
    await again;
  });

  it('args above 64 KB: stored as {truncated:true}, replayed exactly', async () => {
    const ctx = setup();
    const call = await unknownCall(ctx, HUGE);
    expect(storedArgs(ctx, call.stepId)).toEqual({ truncated: true });
    const exact = ctx.h.pipeline.replayArgs(call.stepId);
    expect(exact).toEqual({ kind: 'ok', args: { id: HUGE } });
    const again = ctx.h.pipeline.runAgain(
      { ...call, args: { truncated: true } },
      new AbortController().signal,
    );
    await vi.waitFor(() => expect(ctx.s.spy.calls).toHaveLength(1));
    expect(ctx.s.spy.calls[0]).toEqual({ name: 'fake_send', id: HUGE });
    ctx.s.spy.release.forEach((r) => r());
    await again;
  });

  it('N1: a policy denial after recovery keeps the outcome unknown and starts no executor', async () => {
    const ctx = setup();
    const call = await unknownCall(ctx, CURL);
    vi.spyOn(ctx.h.guard.guardrails, 'decide').mockReturnValue({
      decision: 'deny',
      reasonCodes: ['not_exposed'],
      effectiveMode: 'plan',
      taint: 'clean',
      ruleId: null,
      details: null,
    });
    const result = ctx.h.pipeline.runAgain(
      { ...call, args: storedArgs(ctx, call.stepId) },
      new AbortController().signal,
    );
    // Let the baseline executor return, so a missing policy check fails on its observable effect.
    await vi.waitFor(() =>
      expect(ctx.s.spy.calls.length || ctx.h.approvals.raised.length > 1).toBeTruthy(),
    );
    ctx.s.spy.release.forEach((release) => release());
    expect((await result).status).toBe('unknown');
    expect(ctx.s.spy.calls).toHaveLength(0);
    expect(ctx.h.approvals.raised.at(-1)?.details.rows[0]?.value).toBe('guardrail.denied');
  });

  it('a concluded call drops its sealed args', async () => {
    const ctx = setup();
    const call = await unknownCall(ctx, CURL);
    expect(sealedRows()).toHaveLength(1);
    ctx.h.pipeline.resolveUnknown(call.stepId, 'happened');
    expect(sealedRows()).toEqual([]);
  });

  it('vault locked: run_again is refused with vault.locked and the user is asked again', async () => {
    const ctx = setup();
    const call = await unknownCall(ctx, CURL);
    ctx.sealing.state.locked = true;
    expect(ctx.h.pipeline.replayArgs(call.stepId)).toEqual({
      kind: 'unavailable',
      code: 'vault.locked',
    });
    const outcome = await ctx.h.pipeline.runAgain(call, new AbortController().signal);
    expect(outcome).toMatchObject({ status: 'unknown', errorCode: 'run.outcome_unknown' });
    expect(ctx.s.spy.calls).toEqual([]);
    const card = ctx.h.approvals.raised.at(-1);
    expect(card?.kind).toBe('outcome_unknown');
    expect(card?.details.rows).toEqual([
      { labelKey: RUN_AGAIN_REFUSED_LABEL, value: 'vault.locked' },
    ]);
    // The sealed args are still there: unlocking makes run_again possible again.
    expect(card?.options).toEqual(['happened', 'run_again', 'skip']);
    expect(ctx.h.row(call.stepId)).toMatchObject({ status: 'unknown' });
    ctx.sealing.state.locked = false;
    const again = ctx.h.pipeline.runAgain(call, new AbortController().signal);
    await vi.waitFor(() => expect(ctx.s.spy.calls).toEqual([{ name: 'fake_send', id: CURL }]));
    ctx.s.spy.release.forEach((r) => r());
    await again;
  });

  it('sealed args gone: refused with vault.unreadable; only happened and skip are offered', async () => {
    const ctx = setup();
    const call = await unknownCall(ctx, CURL);
    ctx.sealing.state.lost = true;
    const outcome = await ctx.h.pipeline.runAgain(call, new AbortController().signal);
    expect(outcome).toMatchObject({ status: 'unknown' });
    expect(ctx.h.approvals.raised.at(-1)?.details.rows[0]?.value).toBe('vault.unreadable');
    t.db.write((tx) => tx.conn.prepare('delete from tool_call_sealed_args').run());
    await ctx.h.pipeline.runAgain(call, new AbortController().signal);
    expect(ctx.h.approvals.raised.at(-1)?.options).toEqual(['happened', 'skip']);
    expect(ctx.s.spy.calls).toEqual([]);
    // The user can still say what happened.
    expect(ctx.h.pipeline.resolveUnknown(call.stepId, 'skip').status).toBe('skipped');
  });

  it('no vault: the exact args are kept in memory for this process only', async () => {
    const ctx = setup(false);
    const call = await unknownCall(ctx, CURL);
    expect(sealedRows()).toEqual([]);
    expect(ctx.h.pipeline.replayArgs(call.stepId)).toEqual({ kind: 'ok', args: { id: CURL } });
  });

  it('args that redaction does not change are replayed from args_json, nothing sealed', async () => {
    const ctx = setup();
    const call = await unknownCall(ctx, 'plain');
    expect(sealedRows()).toEqual([]);
    expect(ctx.h.pipeline.replayArgs(call.stepId)).toEqual({ kind: 'ok', args: { id: 'plain' } });
  });
});

describe('a resumed approval runs the exact args (adv-m3 round 2 tools N7)', () => {
  it('awaiting at restart, handed the redacted copy: runs the call that was approved', async () => {
    const s = testSpecs();
    const sealing = fakeSealer();
    const h = toolHarness(t, {
      specs: [s.write],
      sealer: sealing.sealer,
      decide: () => ({ decision: 'ask', reasonCodes: ['mode_ask'] }),
    });
    const call = h.call('note', { id: CURL });
    const first = new AbortController();
    const run = h.pipeline.run(call, first.signal);
    await vi.waitFor(() => expect(h.approvals.raised).toHaveLength(1));
    first.abort('quit');
    await run;
    const redacted = JSON.parse(String(h.row(call.stepId)?.args_json)) as Record<string, unknown>;
    expect(JSON.stringify(redacted)).not.toContain(TOKEN);
    const resumed = h.pipeline.run({ ...call, args: redacted }, new AbortController().signal);
    h.approvals.answer(h.approvals.raised[0]?.approvalId ?? '', 'allow-once');
    expect(await resumed).toMatchObject({ status: 'done' });
    expect(s.spy.calls).toEqual([{ name: 'note', id: CURL }]);
  });

  it('N1: a parked call checks the current policy before invoking its executor', async () => {
    const s = testSpecs();
    let denied = false;
    const h = toolHarness(t, {
      specs: [s.write],
      decide: () =>
        denied
          ? { decision: 'deny', reasonCodes: ['not_exposed'] }
          : { decision: 'ask', reasonCodes: ['mode_ask'] },
    });
    const call = h.call('note', { id: CURL });
    const first = new AbortController();
    const result = h.pipeline.run(call, first.signal);
    await vi.waitFor(() => expect(h.approvals.raised).toHaveLength(1));
    first.abort('quit');
    await result;
    denied = true;
    const resumed = h.pipeline.run({ ...call, args: {} }, new AbortController().signal);
    h.approvals.answer(h.approvals.raised[0]?.approvalId ?? '', 'allow-once');
    expect(await resumed).toMatchObject({ status: 'denied', errorCode: 'guardrail.denied' });
    expect(s.spy.calls).toHaveLength(0);
  });

  it('N1: a live answer uses the sealed input even if its caller edited the request', async () => {
    const s = testSpecs();
    const sealing = fakeSealer();
    const h = toolHarness(t, {
      specs: [s.write],
      sealer: sealing.sealer,
      decide: () => ({ decision: 'ask', reasonCodes: ['mode_ask'] }),
    });
    const call = h.call('note', { id: CURL });
    const run = h.pipeline.run(call, new AbortController().signal);
    await vi.waitFor(() => expect(h.approvals.raised).toHaveLength(1));
    call.args = { id: 'edited' };
    h.approvals.answer(h.approvals.raised[0]?.approvalId ?? '', 'allow-once');
    expect(await run).toMatchObject({ status: 'done' });
    expect(h.guard.inputs).toHaveLength(2);
    expect(h.guard.inputs[1]?.argsDigest).toBe(h.guard.inputs[0]?.argsDigest);
    expect(s.spy.calls).toEqual([{ name: 'note', id: CURL }]);
  });

  it('N1: a reattached approval cannot be used for another tool with the same schema', async () => {
    const s = testSpecs();
    const alias = { ...s.write, name: 'note_copy' };
    const h = toolHarness(t, {
      specs: [s.write, alias],
      decide: () => ({ decision: 'ask', reasonCodes: ['mode_ask'] }),
    });
    const call = h.call('note', { id: 'example' });
    const first = new AbortController();
    const run = h.pipeline.run(call, first.signal);
    await vi.waitFor(() => expect(h.approvals.raised).toHaveLength(1));
    first.abort('quit');
    await run;
    const resumed = h.pipeline.run({ ...call, toolName: alias.name }, new AbortController().signal);
    h.approvals.answer(h.approvals.raised[0]?.approvalId ?? '', 'allow-once');
    await expect(resumed).rejects.toMatchObject({ code: 'run.invalid_transition' });
    expect(s.spy.calls).toEqual([]);
    expect(h.row(call.stepId)?.status).toBe('awaiting_approval');
  });

  it('awaiting with the vault locked: allowed, it fails vault.locked and never runs other args', async () => {
    const s = testSpecs();
    const sealing = fakeSealer();
    const h = toolHarness(t, {
      specs: [s.write],
      sealer: sealing.sealer,
      decide: () => ({ decision: 'ask', reasonCodes: ['mode_ask'] }),
    });
    const call = h.call('note', { id: CURL });
    const first = new AbortController();
    const run = h.pipeline.run(call, first.signal);
    await vi.waitFor(() => expect(h.approvals.raised).toHaveLength(1));
    first.abort('quit');
    await run;
    sealing.state.locked = true;
    const resumed = h.pipeline.run(call, new AbortController().signal);
    h.approvals.answer(h.approvals.raised[0]?.approvalId ?? '', 'allow-once');
    expect(await resumed).toMatchObject({ status: 'failed', errorCode: 'vault.locked' });
    expect(s.spy.calls).toEqual([]);
  });
});
