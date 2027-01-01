import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { fakeSealer } from '../testing/ports';
import { KodaError } from '../../kernel';
import { toolHarness, type ToolHarness } from '../testing/harness';
import type { DynamicToolDefinition, DynamicToolSource, DynamicToolTarget } from '../ports';

let t: MigratedTestDb;
let h: ToolHarness;
let live: DynamicToolDefinition | undefined;
let target: DynamicToolTarget;
let ask: boolean;
let sealing: ReturnType<typeof fakeSealer>;
const name = 'gmail__send';
const execute = vi.fn<DynamicToolSource['execute']>();
const source: DynamicToolSource = {
  list: () => (live ? [live] : []),
  lookup: (key) => (key === live?.name ? live : undefined),
  target: (_def, call) => {
    if (Object.hasOwn(call.args as object, 'koda_account')) throw new KodaError('guardrail.denied');
    return { ...target };
  },
  execute,
};
const input = { message: 'hi' };
const signal = () => new AbortController().signal;
beforeEach(() => {
  t = migratedTestDb();
  ask = false;
  execute.mockReset().mockResolvedValue({ text: 'sent' });
  live = {
    name,
    origin: 'integration',
    originRef: 'gmail',
    description: 'Send email',
    hash: 'a'.repeat(64),
    declared: ['send'],
    defaults: ['network'],
    timeoutMs: 60000,
    tokenEstimate: 200,
    inputSchema: {
      type: 'object',
      properties: { message: { type: 'string' }, to: { type: 'string' } },
      required: ['message'],
      additionalProperties: false,
    },
  };
  target = { accountId: t.ids.next('acc'), serverId: null, configHash: 'v1' };
  sealing = fakeSealer();
  h = toolHarness(t, {
    sealer: sealing.sealer,
    dynamic: source,
    decide: () => (ask ? { decision: 'ask', reasonCodes: ['rule_ask'] } : {}),
  });
  t.db.conn
    .prepare(
      `insert into tool_definitions
 (name,origin,origin_ref,group_key,description,input_schema,classes,classes_override,timeout_ms,timeout_max_ms,definition_hash,token_estimate,updated_at)
 values (?,?,?,?,'stale','{}','["read"]','["read","network"]',5000,5000,?,1,0)`,
    )
    .run(name, live.origin, live.originRef, live.origin, live.hash);
});
afterEach(() => {
  delete source.classify;
  t.close();
});

it('L08 AC 18 and L16 AC 28: classification can only raise live risk and runs before approval', async () => {
  source.classify = async () => ['delete'];
  const result = await h.pipeline.run(h.call(name, input), signal());
  expect(result.status).toBe('done');
  expect(h.guard.inputs[0]?.classes).toEqual(expect.arrayContaining(['send', 'delete']));
});

it('L08 AC 21: a dynamic send with no confirmation remains unresolved until answered', async () => {
  execute.mockRejectedValueOnce(new KodaError('run.outcome_unknown'));
  const call = h.call(name, input);
  const out = await h.pipeline.run(call, signal());
  expect(out).toMatchObject({ status: 'unknown', errorCode: 'run.outcome_unknown' });
  expect(h.row(call.stepId)?.status).toBe('unknown');
  expect(h.approvals.raised.map((a) => a.kind)).toEqual(['outcome_unknown']);
  expect(execute).toHaveBeenCalledTimes(1);
});
it('L16 AC 28: a refused parse never prompts or executes', async () => {
  source.classify = async () => {
    throw new KodaError('integrations.sql_not_read_only');
  };
  const result = await h.pipeline.run(h.call(name, input), signal());
  expect(result.errorCode).toBe('integrations.sql_not_read_only');
  expect(h.guard.inputs).toHaveLength(0);
  expect(execute).not.toHaveBeenCalled();
});

it('L08 AC 18 and L16 AC 6 guard and record the routed account with declared risk despite a stale index', async () => {
  const call = h.call(name, input);
  const result = await h.pipeline.run(call, signal());
  expect(result.status).toBe('done');
  expect(h.guard.inputs[0]?.classes).toContain('send');
  expect(h.row(call.stepId)).toMatchObject({
    integration_account_id: target.accountId,
    unknown_class: 1,
  });
  expect(h.session.events(h.sessionId).at(-1)?.payload).toMatchObject({
    integrationAccountId: target.accountId,
  });
  expect(execute).toHaveBeenCalledTimes(1);
  expect(execute).toHaveBeenCalledWith(
    expect.objectContaining({ hash: live?.hash }),
    target,
    call,
    expect.any(AbortSignal),
  );
});
it('L08 AC 2 and L16 AC 7 reject invalid arguments, secret references and unauthorized account selectors', async () => {
  for (const [args, code] of [
    [{}, 'tool.invalid_input'],
    [{ message: 1 }, 'tool.invalid_input'],
    [{ ...input, extra: true }, 'tool.invalid_input'],
    [{ message: 'secret://ref' }, 'tool.secret_ref_not_accepted'],
    [{ ...input, koda_account: 'acc_other' }, 'guardrail.denied'],
  ] as const) {
    const result = await h.pipeline.run(h.call(name, args), signal());
    expect(result.errorCode).toBe(code);
    if (code === 'guardrail.denied') {
      expect(result.status).toBe('denied');
      expect(h.guard.decisions.at(-1)?.decision).toBe('deny');
      expect(h.types().at(-1)).toBe('tool.denied');
    }
  }
  expect(execute).not.toHaveBeenCalled();
});
it.each(['hash', 'account', 'config', 'revoked', 'disabled', 'raised'])(
  'L15 AC 5 and L16 AC 9 reject a changed %s after approval',
  async (change) => {
    ask = true;
    const call = h.call(name, input);
    const pending = h.pipeline.run(call, signal());
    await vi.waitFor(() => expect(h.approvals.raised).toHaveLength(1));
    if (change === 'hash' && live) live = { ...live, hash: 'b'.repeat(64) };
    if (change === 'raised' && live) live = { ...live, declared: ['delete', 'send'] };
    if (change === 'account') target.accountId = t.ids.next('acc');
    if (change === 'config') target.configHash = 'v2';
    if (change === 'revoked') live = undefined;
    if (change === 'disabled') t.db.conn.prepare('update tool_definitions set enabled=0').run();
    h.approvals.answer(h.approvals.raised[0]?.approvalId ?? '', 'allow-once');
    expect((await pending).status).toBe('failed');
    expect(h.types()).not.toContain('tool.started');
    expect(execute).not.toHaveBeenCalled();
  },
);
it('L08 AC 5 and L15 AC 17 keep frame blocks outside the wrapped, truncated and redacted text', async () => {
  const call = h.call(name, input);
  const serverId = t.ids.next('mcp');
  target.serverId = serverId;
  const blocks = [
    {
      type: 'mcp-app' as const,
      toolCallId: call.stepId,
      serverId,
      resourceUri: 'ui://sample',
      frameBlobId: 'blb_' + 'a'.repeat(64),
    },
  ];
  h.redactor.addSecret('sec_1', 'api', 'password', 'synthetic-value');
  execute.mockResolvedValueOnce({ text: 'synthetic-value' + 'x'.repeat(50000), blocks });
  const result = await h.pipeline.run(call, signal());
  expect(result.blocks).toEqual(blocks);
  expect(result.modelResult).toContain('source="mcp"');
  expect(result.modelResult).not.toContain('synthetic-value');
  expect(result.modelResult).not.toContain('ui://sample');
  expect(h.row(call.stepId)).toMatchObject({ untrusted: 1, truncated: 1 });
  expect(h.taint.untrusted[0]?.source).toBe('mcp');
  expect((await h.pipeline.run(call, signal())).modelResult).toContain('source="mcp"');
  expect(execute).toHaveBeenCalledTimes(1);
});
it('L08 AC 5 wraps remote error content and marks the call failed', async () => {
  execute.mockResolvedValueOnce({ text: 'vendor error', isError: true });
  const result = await h.pipeline.run(h.call(name, input), signal());
  expect(result.status).toBe('failed');
  expect(result.errorCode).toBe('mcp.tool_error');
  expect(result.modelResult).toContain('vendor error');
  expect(result.modelResult).toContain('source="mcp"');
  expect(h.types().at(-1)).toBe('tool.failed');
});
it.each([true, false])(
  'L08 AC 43 times out a persistent server without terminating its process, remote effect %s',
  async (effect) => {
    if (!live) throw new Error('missing fixture');
    live = {
      ...live,
      origin: 'mcp',
      originRef: 'mcp_repo',
      declared: effect ? ['send'] : [],
      defaults: ['execute'],
      timeoutMs: 120000,
    };
    target = { serverId: 'mcp_repo', accountId: null, configHash: 'v1' };
    t.db.conn
      .prepare(
        "update tool_definitions set origin='mcp',origin_ref='mcp_repo',classes_override=null",
      )
      .run();
    execute.mockImplementationOnce(
      (_d, _t, _c, s) =>
        new Promise((_, reject) => s.addEventListener('abort', () => reject(s.reason))),
    );
    const pending = h.pipeline.run(h.call(name, input), signal());
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1));
    t.clock.advance(119999);
    expect(execute.mock.calls[0]?.[3].aborted).toBe(false);
    t.clock.advance(1);
    const result = await pending;
    expect(result.status).toBe(effect ? 'unknown' : 'failed');
    if (effect) expect(h.approvals.raised.map((a) => a.kind)).toEqual(['outcome_unknown']);
    else {
      expect(result.errorCode).toBe('tool.timeout');
      expect(result.modelResult).toContain('may still be running remotely');
    }
  },
);

it('L09 AC 7 keeps integration recipients out of the local file target list', async () => {
  const args = { message: 'hi', to: 'recipient@example.invalid' };
  const result = await h.pipeline.run(h.call(name, args), signal());
  expect(result.status).toBe('done');
  expect(h.guard.inputs).toHaveLength(2);
  for (const d of h.guard.inputs) {
    expect(d.args).toEqual(args);
    expect(d.facts?.paths).toEqual([]);
  }
});

it('L09 AC 7 evaluates the original arguments, rechecks the decision and stores only redacted values', async () => {
  const value = 'synthetic-content';
  h.redactor.addSecret('sec_1', 'api', 'password', value);
  const call = h.call(name, { message: value });
  const result = await h.pipeline.run(call, signal());
  expect(result.status).toBe('done');
  expect(h.guard.inputs).toHaveLength(2);
  for (const d of h.guard.inputs) expect(d.args).toEqual({ message: value });
  expect(h.row(call.stepId)?.args_json).not.toContain(value);
  expect(execute.mock.calls[0]?.[2].args).toEqual({ message: value });
});

it('L08 AC 18 approves the same account once and refuses a later policy denial', async () => {
  ask = true;
  const call = h.call(name, input);
  const wait = h.pipeline.run(call, signal());
  await vi.waitFor(() => expect(h.approvals.raised).toHaveLength(1));
  h.approvals.answer(h.approvals.raised[0]?.approvalId ?? '', 'allow-once');
  expect((await wait).status).toEqual('done');
  expect(execute).toHaveBeenCalledTimes(1);
  const decide = h.guard.guardrails.decide;
  let checking = false;
  h.guard.guardrails.decide = (inbound) => {
    const decision = decide(inbound);
    if (checking) return { ...decision, decision: 'deny', reasonCodes: ['not_exposed'] };
    checking = true;
    return { ...decision, decision: 'allow' };
  };
  expect((await h.pipeline.run(h.call(name, input), signal())).status).toBe('denied');
  expect(execute).toHaveBeenCalledTimes(1);
});

it('L15 AC 18 delivers the opt-in notice without accepting unrelated app or text blocks', async () => {
  const notice = { type: 'text' as const, markdown: 'mcp.app_available_off' };
  execute.mockResolvedValueOnce({
    text: 'ok',
    blocks: [notice, { type: 'text', markdown: 'not a notice' }],
  });
  const result = await h.pipeline.run(h.call(name, input), signal());
  expect(result.blocks).toEqual([notice]);
  expect(result.modelResult).not.toContain('mcp.app_available_off');
});

it('L08 AC 22 refuses a resumed approval whose binding was lost even with plain arguments', async () => {
  ask = true;
  const call = h.call(name, input);
  const ac = new AbortController();
  const first = h.pipeline.run(call, ac.signal);
  await vi.waitFor(() => expect(h.approvals.raised).toHaveLength(1));
  ac.abort('quit');
  expect((await first).status).toBe('awaiting_approval');
  expect(
    t.db.conn.prepare('delete from tool_call_sealed_args where step_id=?').run(call.stepId).changes,
  ).toBe(1);
  const resumed = h.pipeline.run(call, signal());
  h.approvals.answer(h.approvals.raised[0]?.approvalId ?? '', 'allow-once');
  expect((await resumed).errorCode).toBe('mcp.tool_changed');
  expect(execute).not.toHaveBeenCalled();
});

it('L15 AC 17: a frame action cannot route to a different managed account or a native tool', async () => {
  const call = h.call(name, input);
  const frame = {
    ...call,
    app: { check: vi.fn(), target: { ...target, accountId: t.ids.next('acc') } },
  };
  expect((await h.pipeline.run(frame, signal())).status).not.toBe('done');
  expect(execute).not.toHaveBeenCalled();
  const native = h.call('tool_search', { query: 'gmail' });
  expect((await h.pipeline.run({ ...native, app: frame.app }, signal())).status).not.toBe('done');
});

it.each([true, false])(
  'L15 AC 17 / L08 AC 18: only a live frame keeps its binding on a completed run, locked=%s',
  async (locked) => {
    ask = true;
    sealing.state.locked = locked;
    t.db.conn.prepare("update runs set status='completed' where id=?").run(h.runId);
    const frame = { ...h.call(name, input), app: { check: vi.fn(), target } };
    const first = h.pipeline.run(frame, signal());
    await expect.poll(() => h.approvals.raised).toHaveLength(1);
    const other = h.call(name, input);
    const second = h.pipeline.run(other, signal());
    await expect.poll(() => h.approvals.raised).toHaveLength(2);
    h.approvals.answer(h.approvals.raised[0]?.approvalId ?? '', 'allow-once');
    h.approvals.answer(h.approvals.raised[1]?.approvalId ?? '', 'deny');
    expect((await second).status).toBe('denied');
    expect((await first).status).toBe('done');
    expect(execute).toHaveBeenCalledTimes(1);
    expect(h.pipeline.replayArgs(frame.stepId)).not.toHaveProperty('binding');
    h.pipeline.recoverInterrupted();
    expect(h.pipeline.replayArgs(other.stepId)).not.toHaveProperty('binding');
  },
);

it.each(['deny', 'expired', 'quit', 'restart'] as const)(
  'L15 AC 17 / L08 AC 22: %s releases a gesture on a running run',
  async (end) => {
    ask = true;
    const frame = { ...h.call(name, input), app: { check: vi.fn(), target } };
    const ac = new AbortController();
    const action = h.pipeline.run(frame, ac.signal);
    await expect.poll(() => h.approvals.raised).toHaveLength(1);
    expect(h.pipeline.replayArgs(frame.stepId)).toHaveProperty('binding');
    if (end === 'restart') {
      h.pipeline.recoverInterrupted();
      h.approvals.answer(h.approvals.raised[0]?.approvalId ?? '', 'allow-once');
    } else if (end === 'quit') ac.abort('quit');
    else h.approvals.answer(h.approvals.raised[0]?.approvalId ?? '', end);
    expect((await action).status).not.toBe('done');
    expect(execute).not.toHaveBeenCalled();
    expect(h.pipeline.replayArgs(frame.stepId)).not.toHaveProperty('binding');
  },
);

it('L15 AC 17: a late allow cannot revive a cancelled frame step', async () => {
  ask = true;
  const frame = { ...h.call(name, input), app: { check: vi.fn(), target } };
  const action = h.pipeline.run(frame, signal());
  await expect.poll(() => h.approvals.raised).toHaveLength(1);
  t.db.conn.prepare("update tool_calls set status='cancelled' where step_id=?").run(frame.stepId);
  h.approvals.answer(h.approvals.raised[0]?.approvalId ?? '', 'allow-once');
  expect((await action).status).toBe('cancelled');
  expect(execute).not.toHaveBeenCalled();
  expect(h.row(frame.stepId)?.status).toBe('cancelled');
  expect(h.pipeline.replayArgs(frame.stepId)).not.toHaveProperty('binding');
});

it('L15 AC 17: an abandoned approval leaves no volatile frame binding', async () => {
  ask = true;
  sealing.state.locked = true;
  const frame = { ...h.call(name, input), app: { check: vi.fn(), target } };
  vi.spyOn(h.approvals.approvals, 'wait').mockRejectedValueOnce(new KodaError('db.conflict'));
  await expect(h.pipeline.run(frame, signal())).rejects.toMatchObject({ code: 'db.conflict' });
  expect(h.pipeline.replayArgs(frame.stepId)).not.toHaveProperty('binding');
  await expect(h.pipeline.run(frame, signal())).rejects.toMatchObject({ code: 'mcp.app_disabled' });
  expect(execute).not.toHaveBeenCalled();
});

it.each(['same', 'account', 'config', 'input', 'classes', 'revoked'])(
  'L09 AC 47: an external one-turn grant cannot outlive its %s binding',
  async (change) => {
    ask = true;
    let grant: string | null = null;
    let active = true;
    const authority = {
      scope: 'local',
      active: () => active,
      retry: () => {
        const id = grant;
        grant = null;
        return id;
      },
    };
    const first = h.pipeline.runRuntime(h.call(name, input), signal(), authority);
    await vi.waitFor(() => expect(h.approvals.raised).toHaveLength(1));
    const approval = h.approvals.raised[0]?.approvalId ?? '';
    h.approvals.answer(approval, 'expired');
    expect((await first).status).toBe('denied');
    grant = approval;
    if (change === 'account') target.accountId = t.ids.next('acc');
    if (change === 'config') target.configHash = 'v2';
    if (change === 'classes' && live) live = { ...live, declared: ['send', 'spend'] };
    const repeat = h.call(name, change === 'input' ? { message: 'different' } : input);
    if (change === 'revoked') active = false;
    const again = h.pipeline.runRuntime(repeat, signal(), authority);
    if (change === 'same') {
      expect((await again).status).toBe('done');
      expect(h.row(repeat.stepId)).toMatchObject({ decision: 'allow', approval_id: approval });
      expect(h.approvals.raised).toHaveLength(1);
      expect(execute).toHaveBeenCalledTimes(1);
      return;
    }
    if (change === 'revoked') {
      await expect(again).rejects.toMatchObject({ code: 'runtime.blocked_by_policy' });
    } else {
      await vi.waitFor(() => expect(h.approvals.raised).toHaveLength(2));
      h.approvals.answer(h.approvals.raised[1]?.approvalId ?? '', 'deny');
      expect((await again).status).toBe('denied');
    }
    expect(execute).not.toHaveBeenCalled();
  },
);
it('L09 §5.8: a revoked external turn cannot spend a pending answer', async () => {
  ask = true;
  let active = true;
  const pending = h.pipeline.runRuntime(h.call(name, input), signal(), {
    scope: 'local',
    active: () => active,
    retry: () => null,
  });
  await vi.waitFor(() => expect(h.approvals.raised).toHaveLength(1));
  active = false;
  h.approvals.answer(h.approvals.raised[0]?.approvalId ?? '', 'allow-once');
  expect((await pending).status).toBe('denied');
  expect(execute).not.toHaveBeenCalled();
});
