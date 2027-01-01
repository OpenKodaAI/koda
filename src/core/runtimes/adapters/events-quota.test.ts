import { expect, it, onTestFinished } from 'vitest';
import { all, fixture } from './fixture';
import { createExternalRuntimes } from './index';

const reset = 1_900_000_000;

async function session(kind: 'claude-cli' | 'codex') {
  const {
    start,
    deps,
    launch,
    turn,
    peers: [peer],
  } = fixture();
  start.installation = kind;
  if (kind === 'claude-cli') {
    launch.argv = ['claude'];
    launch.mediation = 'http-hook';
  }
  const registry = createExternalRuntimes(deps);
  onTestFinished(() => registry.close());
  const runtime = registry.select(kind);
  const handle = await runtime.start(start);
  return async (...frames: object[]) => {
    await runtime.send(handle, turn);
    for (const f of frames) peer.emit(f);
    return all(runtime.events(handle));
  };
}

function codexEnd(status = 'failed', code: string | null = 'usageLimitExceeded', id = 'turn') {
  return {
    method: 'turn/completed',
    params: {
      threadId: 'T',
      turn: { id, status, error: { message: 'private diagnostics', codexErrorInfo: code } },
    },
  };
}
const full = {
  method: 'account/rateLimits/updated',
  params: {
    rateLimits: { primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: reset } },
  },
};
const notification = (turnId: string, willRetry: boolean) => ({
  method: 'error',
  params: { threadId: 'T', turnId, willRetry, error: codexEnd().params.turn.error },
});
const signedOut = { type: 'runtime.error', error: { code: 'provider.cli_signed_out' } };
const quota = { type: 'runtime.error', error: { code: 'provider.usage_limit' } };

it('L04 AC 26: a failed Codex turn emits one quota refusal and a distinct window report', async () => {
  const send = await session('codex');
  const events = await send(full, notification('turn', false), codexEnd());
  expect(events).toMatchObject([
    { type: 'turn.started' },
    {
      type: 'rate_limit.reported',
      windows: [{ key: 'primary', used: 100, resetsAt: new Date(reset * 1000).toISOString() }],
    },
    quota,
    { type: 'turn.completed', stopReason: 'error' },
  ]);
  expect(JSON.stringify(events)).not.toContain('private diagnostics');
  expect(await send(codexEnd())).toContainEqual(
    expect.objectContaining({ type: 'runtime.error', error: expect.objectContaining(quota.error) }),
  );
});

it('L04 AC 26: Codex accepts a terminal error only for its turn and never infers it from usage', async () => {
  const send = await session('codex');
  const failed = codexEnd('failed', null);
  const errors = async (...frames: object[]) =>
    (await send(...frames)).filter((e) => e.type === 'runtime.error');
  expect(await errors(full, codexEnd('completed'))).toEqual([]);
  expect(await errors(codexEnd('interrupted'))).toEqual([]);
  expect(await errors(codexEnd('failed', 'usageLimitExceeded', 'other'), failed)).toEqual([]);
  expect(await errors(notification('other', false), failed)).toEqual([]);
  expect(
    await errors(
      { method: 'error', params: { ...notification('turn', false).params, threadId: 'other' } },
      failed,
    ),
  ).toEqual([]);
  expect(await errors(notification('turn', true), failed)).toEqual([]);
  expect(await errors(codexEnd('failed', 'rateLimitExceeded'))).toEqual([]);
  expect(await errors(notification('turn', false), codexEnd('failed', 'badRequest'))).toEqual([]);
  expect(await errors(notification('turn', false), failed)).toMatchObject([quota]);
  expect(await errors(failed)).toEqual([]);
});

const result = (is_error: boolean) => ({ type: 'result', subtype: 'success', is_error });
const claudeRate = (status: string, details: object = {}) => ({
  type: 'rate_limit_event',
  rate_limit_info: { status, ...details },
});
it('L04 AC 26: Claude carries a rejected reset without inventing utilization or a window', async () => {
  const send = await session('claude-cli');
  const events = await send(claudeRate('rejected', { resetsAt: reset }), result(true));
  expect(events).toMatchObject([
    { type: 'turn.started' },
    {
      type: 'runtime.error',
      error: { code: 'provider.usage_limit', message: { params: { resetAt: reset * 1000 } } },
    },
    { type: 'turn.completed', stopReason: 'error' },
  ]);
  expect(await send(claudeRate('rejected'), result(true))).toMatchObject([
    { type: 'turn.started' },
    quota,
    { type: 'turn.completed', stopReason: 'error' },
  ]);
});

it('L04 AC 26: Claude warnings, a recovered attempt and the previous turn cannot authorize a hop', async () => {
  const send = await session('claude-cli');
  const details = { rateLimitType: 'five_hour', utilization: 1, resetsAt: reset };
  const warning = claudeRate('allowed_warning', details);
  const rejected = claudeRate('rejected', details);
  const reports = [
    { type: 'turn.started' },
    { type: 'rate_limit.reported', windows: [{ key: 'five_hour', used: 100 }] },
  ];
  expect(await send(warning, result(true))).toMatchObject([
    ...reports,
    { type: 'turn.completed', stopReason: 'error' },
  ]);
  expect(await send(rejected, result(false))).toMatchObject([
    ...reports,
    { type: 'turn.completed', stopReason: 'end' },
  ]);
  expect(await send(result(true))).toMatchObject([
    { type: 'turn.started' },
    { type: 'turn.completed', stopReason: 'error' },
  ]);
  expect(
    (await send(rejected, warning, result(true))).some((e) => e.type === 'runtime.error'),
  ).toBe(false);
  expect(
    (await send(rejected, { ...result(true), subtype: 'error_max_turns' })).some(
      (e) => e.type === 'runtime.error',
    ),
  ).toBe(false);
  expect(await send(rejected, result(true))).toMatchObject([
    ...reports,
    quota,
    { type: 'turn.completed', stopReason: 'error' },
  ]);
});

it('L04 AC 26: a missing Claude window key and invalid deadline cannot hide a genuine refusal or create a deadline', async () => {
  const send = await session('claude-cli');
  const events = await send(
    claudeRate('rejected', { utilization: 1, resetsAt: Number.MAX_SAFE_INTEGER }),
    result(true),
  );
  expect(events).toMatchObject([
    { type: 'turn.started' },
    quota,
    { type: 'turn.completed', stopReason: 'error' },
  ]);
  expect(events[1]).toMatchObject({ error: { message: { key: 'provider.usage_limit' } } });
  expect(JSON.stringify(events)).not.toContain('resetAt');
});
it('L04 AC 26: a main Claude rate limit needs an error result, with no subagent or prose inference', async () => {
  const send = await session('claude-cli');
  const assistant = { type: 'assistant', error: 'rate_limit', message: { content: [] } };
  expect(await send(assistant, result(true))).toMatchObject([
    { type: 'turn.started' },
    quota,
    { type: 'turn.completed', stopReason: 'error' },
  ]);
  expect(await send(assistant, result(false))).toMatchObject([
    { type: 'turn.started' },
    { type: 'turn.completed', stopReason: 'end' },
  ]);
  expect(await send({ ...claudeRate('rejected'), agent_id: 'nested' }, result(true))).toMatchObject(
    [{ type: 'turn.started' }, { type: 'turn.completed', stopReason: 'error' }],
  );
  expect(await send({ ...assistant, agent_id: 'nested' }, result(true))).toMatchObject([
    { type: 'turn.started' },
    { type: 'turn.completed', stopReason: 'error' },
  ]);
  expect(await send({ ...assistant, parent_tool_use_id: 'nested' }, result(true))).toMatchObject([
    { type: 'turn.started' },
    { type: 'turn.completed', stopReason: 'error' },
  ]);
  expect(
    await send(assistant, { ...assistant, error: 'authentication_failed' }, result(true)),
  ).toMatchObject([
    { type: 'turn.started' },
    signedOut,
    { type: 'turn.completed', stopReason: 'error' },
  ]);
  expect(await send({ ...result(true), result: 'rate_limit usageLimitExceeded' })).toMatchObject([
    { type: 'turn.started' },
    { type: 'turn.completed', stopReason: 'error' },
  ]);
});

it('L04 AC 26: malformed optional telemetry neither creates a window nor masks a rejection', async () => {
  const send = await session('claude-cli');
  for (const details of [
    { rateLimitType: 'five_hour', utilization: 'unknown' },
    { rateLimitType: 'five_hour', utilization: -1 },
    { rateLimitType: 'five_hour', utilization: 1.5 },
    { rateLimitType: '', utilization: 1 },
  ]) {
    expect(await send(claudeRate('rejected', details), result(true))).toMatchObject([
      { type: 'turn.started' },
      quota,
      { type: 'turn.completed', stopReason: 'error' },
    ]);
  }
});

it('L04 AC 26: a malformed Codex reset does not erase a real measurement or authorize a hop', async () => {
  const send = await session('codex');
  expect(
    await send(
      {
        method: 'account/rateLimits/updated',
        params: {
          rateLimits: {
            primary: { usedPercent: 99, resetsAt: Number.MAX_SAFE_INTEGER },
            secondary: { usedPercent: 105, resetsAt: reset },
          },
        },
      },
      codexEnd('completed'),
    ),
  ).toMatchObject([
    { type: 'turn.started' },
    { type: 'rate_limit.reported', windows: [{ key: 'primary', used: 99, resetsAt: null }] },
    { type: 'turn.completed', stopReason: 'end' },
  ]);
});

it('L05 §5.4 only a failed main Claude reply confirms sign-out for the current turn', async () => {
  const send = await session('claude-cli');
  const auth = { type: 'assistant', error: 'authentication_failed', message: { content: [] } };
  const errors = async (...frames: object[]) =>
    (await send(...frames)).filter((event) => event.type === 'runtime.error');
  expect(await errors(auth, result(true))).toMatchObject([signedOut]);
  expect(await errors(auth, claudeRate('allowed'), result(true))).toMatchObject([signedOut]);
  expect(await errors(auth, { ...result(true), subtype: 'error_during_execution' })).toMatchObject([
    signedOut,
  ]);
  expect(await errors(auth, result(false))).toEqual([]);
  expect(await errors(result(true))).toEqual([]);
  expect(await errors(auth, { ...auth, error: null }, result(true))).toEqual([]);
  expect(await errors(auth, { ...auth, error: 'rate_limit' }, result(true))).toMatchObject([quota]);
  expect(await errors({ ...auth, agent_id: 'nested' }, result(true))).toEqual([]);
  expect(await errors({ ...auth, parent_tool_use_id: 'nested' }, result(true))).toEqual([]);
  expect(await errors({ ...result(true), result: 'authentication_failed' })).toEqual([]);
  expect(await errors(auth, { ...result(true), subtype: 'error_max_turns' })).toEqual([]);
});

it('L05 §5.4 R4065: only the terminal error of a failed Codex turn confirms sign-out', async () => {
  const send = await session('codex');
  const errors = async (...frames: object[]) =>
    (await send(...frames)).filter((event) => event.type === 'runtime.error');
  const failed = codexEnd('failed', null);
  const noted = (willRetry: boolean) => ({
    method: 'error',
    params: { threadId: 'T', turnId: 'turn', willRetry, error: { codexErrorInfo: 'unauthorized' } },
  });
  expect(await errors(codexEnd('failed', 'unauthorized'))).toMatchObject([signedOut]);
  expect(await errors(noted(false), failed)).toMatchObject([signedOut]);
  expect(await errors(noted(true), failed)).toEqual([]);
  expect(await errors(codexEnd('completed', 'unauthorized'))).toEqual([]);
  expect(await errors(codexEnd('interrupted', 'unauthorized'))).toEqual([]);
  expect(await errors(noted(false), codexEnd('failed', 'badRequest'))).toEqual([]);
});
