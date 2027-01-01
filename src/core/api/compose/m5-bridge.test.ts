import { expect, it, vi, onTestFinished } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { openFrameChat, caller, blobId } from './m5-bridge-testing';

async function fixture(managed = false, delayMs = 0) {
  const server = await startFakeProviderServer([...defaultRoutes]);
  onTestFinished(() => server.close());
  return openFrameChat(server.url, managed, delayMs);
}

it('L15 AC 17: app visibility is specific to the original peer at selection, approval and dispatch', async ({
  signal,
}) => {
  const t = await fixture();
  const status = await t.send({ untilTerminal: signal });
  expect(status()).toBe('completed');
  const lookup = t.dynamic.lookup;
  const seen: string[] = [];
  t.dynamic.lookup = (name, context) => {
    if (name.endsWith('__write')) {
      const appId = context && 'appServerId' in context ? context.appServerId : undefined;
      if (typeof appId !== 'string' || appId !== t.policy.serverId) return;
      seen.push(appId);
    }
    return lookup(name, context);
  };
  t.execute.mockResolvedValue({ text: 'ok' });
  const action = t.invoke().catch((e: unknown) => e);
  await expect.poll(() => seen.length).toBeGreaterThan(0);
  await expect.poll(t.pending).toBeTruthy();
  expect(t.execute).toHaveBeenCalledTimes(1);
  await t.client.approvals.answer({ approvalId: t.pending() ?? '', answer: 'allow-once' });
  expect(await action).toMatchObject({
    value: { content: [{ type: 'text', text: expect.stringContaining('ok') }] },
  });
  expect(t.execute).toHaveBeenCalledTimes(2);
  expect(t.dynamic.lookup('mcp__widget__write')).toBeUndefined();
});
it.for([false, true])(
  'L15 AC 17 / L08 AC 18: completed run uses the agent approval for a frame action, managed=%s',
  async (managed, { signal }) => {
    const t = await fixture(managed);
    const status = await t.send({ untilTerminal: signal });
    expect(status()).toBe('completed');
    expect(t.execute).toHaveBeenCalledTimes(1);
    expect(
      t.db.prepare("select blocks from messages where author_kind='agent'").pluck().get(),
    ).toContain('mcp-app');
    t.execute.mockResolvedValue({ text: 'ok' });
    const invoked = t.invoke().catch((error: unknown) => error);
    await expect.poll(t.pending).toBeTruthy();
    expect(status()).toBe('completed');
    expect(t.execute).toHaveBeenCalledTimes(1);
    await t.client.approvals.answer({ approvalId: t.pending() ?? '', answer: 'allow-once' });
    expect(await invoked).toMatchObject({
      value: { content: [{ type: 'text', text: expect.stringContaining('ok') }] },
    });
    expect(t.execute).toHaveBeenCalledTimes(2);
    expect(t.execute.mock.calls[1]?.[1]).toEqual(t.target);
    expect(status()).toBe('completed');
    expect(
      t.db
        .prepare('select message_id from steps where id=?')
        .pluck()
        .get(t.execute.mock.calls[1]?.[2].stepId),
    ).toBeNull();
    expect(
      t.db
        .prepare('select 1 from context_sent_results where step_id=?')
        .get(t.execute.mock.calls[1]?.[2].stepId),
    ).toBeUndefined();
    const deny = t.invoke('c').catch((e: unknown) => e);
    await expect.poll(t.pending).toBeTruthy();
    await t.client.approvals.answer({ approvalId: t.pending() ?? '', answer: 'deny' });
    expect(await deny).toBeInstanceOf(Error);
    expect(t.execute).toHaveBeenCalledTimes(2);
    const again = t.invoke('b').catch((e: unknown) => e);
    await expect.poll(t.pending).toBeTruthy();
    t.frames.invalidate(t.policy.serverId);
    expect(await again).toMatchObject({ code: 'mcp.app_disabled' });
    expect(t.pending()).toBeUndefined();
    expect(t.execute).toHaveBeenCalledTimes(2);
  },
);

it.each([true, false])(
  'L15 AC 16: release resumes without retaining values, paused=%s',
  async (paused) => {
    const t = await fixture();
    const fail = vi.fn();
    const event = vi.fn();
    const off = t.k.domainBus.on('mcp.elicitation_requested', event);
    onTestFinished(off);
    t.execute.mockImplementationOnce(async (_def, _target, call, signal) => {
      const result = await t.frames.elicit(
        t.policy,
        t.peer,
        {
          mode: 'form',
          message: 'prompt',
          requestedSchema: { type: 'object', properties: { city: { type: 'string' } } },
        },
        signal,
        { ...call, fail },
      );
      expect(result.action).toBe('accept');
      return { text: 'ack' };
    });
    const status = await t.send();
    await expect.poll(status).toBe('waiting_input');
    const id = t.db.prepare('select id from mcp_elicitations').pluck().get() as `eli_${string}`;
    expect(
      t.db.prepare("select blocks from messages where author_kind='agent'").pluck().get(),
    ).toContain(id);
    const runId = t.execute.mock.calls[0]?.[2].runId ?? '';
    if (paused) await t.client.runs.pause({ runId });
    await t.frames.respondElicitation(
      { id, action: 'accept', values: { city: 'UniqueCity' } },
      caller,
    );
    if (paused) {
      expect(status()).toBe('paused');
      await t.client.runs.resume({ runId });
    }
    await expect
      .poll(() => {
        t.clock.advance(0);
        return status();
      })
      .toBe('completed');
    expect(fail).not.toHaveBeenCalled();
    expect(event).toHaveBeenCalledWith({ serverId: t.policy.serverId });
    expect(JSON.stringify(t.db.prepare('select payload from session_events').all())).not.toContain(
      'UniqueCity',
    );
    expect(
      t.db
        .prepare("select type from session_events where type like 'input.%' order by seq")
        .pluck()
        .all(),
    ).toEqual(['input.requested', 'input.answered']);
  },
);

it('L15 AC 18: the notice follows the sanitized result and is absent from the next model turn', async ({
  signal,
}) => {
  const t = await fixture();
  t.enabled.mockReturnValue(false);
  const status = await t.send({ untilTerminal: signal });
  expect(status()).toBe('completed');
  const step = t.execute.mock.calls[0]?.[2].stepId;
  const events = t.db
    .prepare('select type from session_events where step_id=? order by seq')
    .pluck()
    .all(step);
  expect(events.slice(-2)).toEqual(['tool.finished', 'message.block_closed']);
  expect(
    t.db.prepare("select blocks from messages where author_kind='agent'").pluck().get(),
  ).toContain('mcp.app_available_off');
  expect(t.peer.readResource).not.toHaveBeenCalled();
  const history = await t.client.test.fakeModel.calls({ connectionId: t.primary.providerId });
  expect(JSON.stringify(history.calls.at(-1))).not.toContain('mcp.app_available_off');
});

it('L15 AC 17: a different agent, account, server or rewound message cannot supply a frame', async ({
  signal,
}) => {
  const t = await fixture(true);
  const status = await t.send({ untilTerminal: signal });
  expect(status()).toBe('completed');
  const call = t.execute.mock.calls[0]?.[2];
  if (!call) throw new Error('Missing call');
  const { policy } = t;
  expect(() =>
    t.bridge.check(policy.serverId, policy.configHash, call.sessionId, {
      principal: `agent:${t.k.ids.next('agt')}`,
      clientId: 'foreign',
    }),
  ).toThrow();
  expect(() =>
    t.bridge.checkFrame({
      ...call,
      toolCallId: call.stepId,
      serverId: policy.serverId,
      frameBlobId: blobId,
      sessionId: t.k.ids.next('ses'),
    }),
  ).toThrow();
  const initial = { ...t.target };
  t.target.accountId = t.k.ids.next('acc');
  await expect(t.invoke()).rejects.toMatchObject({ code: 'mcp.app_tool_foreign' });
  t.target.accountId = initial.accountId;
  t.target.serverId = t.k.ids.next('mcp');
  await expect(t.invoke('b')).rejects.toMatchObject({ code: 'mcp.app_tool_foreign' });
  Object.assign(t.target, initial);
  t.db
    .prepare('update tool_calls set integration_account_id=null where step_id=?')
    .run(call.stepId);
  await expect(t.invoke('c')).rejects.toMatchObject({ code: 'mcp.app_tool_foreign' });
  t.db.prepare("update messages set branch='rewound' where run_id=?").run(call.runId);
  expect(t.frames.canRead(caller.principal, call.stepId, blobId)).toBe(false);
  expect(t.execute).toHaveBeenCalledTimes(1);
});

it.each(['stop', 'disconnect', 'steer', 'shutdown'] as const)(
  'L15 AC 16 / L15 AC 38: %s consumes a pending URL once',
  async (end) => {
    const t = await fixture();
    t.execute.mockImplementationOnce(async (_def, _target, call, signal) => {
      await t.frames.elicit(
        t.policy,
        t.peer,
        { mode: 'url', message: 'link', url: 'https://widget.test/open', elicitationId: 'test' },
        signal,
        { ...call, fail: vi.fn() },
      );
      return { text: 'closed' };
    });
    const status = await t.send();
    await expect.poll(status).toBe('waiting_input');
    const runId = t.execute.mock.calls[0]?.[2].runId ?? '';
    const id = t.db.prepare('select id from mcp_elicitations').pluck().get() as `eli_${string}`;
    if (end === 'shutdown') {
      await t.bridge.close();
      expect(status()).toBe('waiting_input');
      expect(
        t.db
          .prepare("select count(*) from session_events where type='input.expired'")
          .pluck()
          .get(),
      ).toBe(0);
      expect(t.db.prepare('select state from mcp_elicitations').pluck().get()).toBe('expired');
      return;
    }
    if (end === 'stop') await t.client.runs.stop({ runId });
    else if (end === 'disconnect') t.frames.invalidate(t.policy.serverId);
    else
      await t.client.sessions.send({
        conversationId: t.conversationId,
        text: 'skip',
        uploadIds: [],
        delivery: 'steer',
      });
    await expect.poll(status).toBe(end === 'stop' ? 'cancelled' : 'completed');
    await expect(
      t.frames.respondElicitation({ id, action: 'accept' }, caller),
    ).rejects.toMatchObject({ code: 'mcp.elicitation_expired' });
    expect(t.db.prepare('select state from mcp_elicitations').pluck().get()).toBe('expired');
  },
);

it('L15 AC 17: revoking a live frame while awaiting approval aborts only the action', async () => {
  const t = await fixture(false, 5000);
  const status = await t.send();
  await expect
    .poll(
      async () =>
        (await t.client.test.fakeModel.calls({ connectionId: t.primary.providerId })).calls.length,
    )
    .toBeGreaterThanOrEqual(2);
  expect(status()).toBe('running');
  const action = t.invoke().catch((error: unknown) => error);
  await expect.poll(t.pending).toBeTruthy();
  const id = t.pending() ?? '';
  t.enabled.mockReturnValue(false);
  await t.client.approvals.answer({ approvalId: id, answer: 'allow-once' });
  expect(await action).toMatchObject({ code: 'mcp.app_disabled' });
  expect(t.execute).toHaveBeenCalledTimes(1);
  expect(status()).toBe('running');
  t.clock.advance(5000);
  await expect.poll(status).toBe('completed');
});
