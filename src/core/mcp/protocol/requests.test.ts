import { Client } from '@modelcontextprotocol/client';
import { describe, expect, it, vi } from 'vitest';
import { FakeClock, KodaError } from '../../kernel';
import { createRequests, type RequestHooks } from './requests';

const policy = {
  serverId: 'server',
  name: 'demo',
  configHash: 'a'.repeat(64),
  scope: { kind: 'workspace' as const },
  callTimeoutMs: 5000,
  concurrency: 2,
};
const params = { message: 'Select', requestedSchema: { type: 'object' as const, properties: {} } };
const caller = { principal: 'local-desktop' as const, clientId: 'browser' };
const first = { runId: 'a', sessionId: '1', caller };
const second = { runId: 'b', sessionId: '2', caller };
const signal = new AbortController().signal;
const timeout = 5_000;
function setup() {
  const client = new Client({ name: 'test', version: '1' });
  const clock = new FakeClock();
  const elicit = vi.fn<RequestHooks['elicit']>(async (_p, _c, _input, _signal, context) => ({
    action: context ? 'decline' : 'cancel',
  }));
  const authorize = vi.fn<RequestHooks['authorize']>(async () => {});
  const calls = createRequests(clock, { elicit, authorize });
  return { client, clock, calls, elicit, authorize };
}

describe('MCP request lifetimes', () => {
  it('L15 AC 40: expires questions outside runs even after successful output', async () => {
    const { client, calls, elicit } = setup();
    await expect(
      calls.request(
        client,
        async () => {
          expect(await calls.elicit(policy, client, params, signal)).toEqual({ action: 'cancel' });
          return 'successful';
        },
        { timeout },
      ),
    ).rejects.toMatchObject({ code: 'mcp.elicitation_expired' });
    expect(elicit.mock.calls[0]?.[4]).toBeUndefined();
  });
  it('routes embedded input to the active operation on the same negotiated peer', async () => {
    const { client, calls, elicit } = setup();
    vi.spyOn(client, 'getNegotiatedProtocolVersion').mockReturnValue('2026-07-28');
    const ask = async () => {
      await Promise.resolve();
      return calls.elicit(policy, client, params, signal);
    };
    const results = await Promise.all(
      [first, second].map((operation) => calls.request(client, ask, { operation, timeout })),
    );
    expect(results).toEqual([{ action: 'decline' }, { action: 'decline' }]);
    expect(elicit.mock.calls.map((c) => c[4]?.runId)).toEqual(['a', 'b']);
  });
  it('cannot attribute an uncorrelated legacy prompt to either concurrent run', async () => {
    const { client, calls, elicit } = setup();
    let resume!: () => void;
    const ready = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const tasks = [first, second].map((operation) =>
      calls.request(client, () => ready, { operation, timeout }),
    );
    expect(await calls.elicit(policy, client, params, signal)).toEqual({ action: 'cancel' });
    expect(elicit.mock.calls[0]?.[4]).toBeUndefined();
    resume();
    await Promise.all(
      tasks.map((task) => expect(task).rejects.toMatchObject({ code: 'mcp.elicitation_expired' })),
    );
  });
  it('L15 AC 43: requests step-up for the triggering run only and never retries its tool', async () => {
    const { client, calls, authorize } = setup();
    const target = {
      owner: { serverId: policy.serverId },
      resource: 'https://example.org/mcp',
      scopes: ['api'],
    };
    const send = vi.fn(async () => {
      await Promise.resolve();
      calls.stepUp(target);
      throw new Error('peer error');
    });
    await Promise.all([
      expect(calls.request(client, send, { operation: first, timeout })).rejects.toMatchObject({
        code: 'mcp.auth_required',
      }),
      expect(calls.request(client, async () => 1, { operation: second, timeout })).resolves.toBe(1),
    ]);
    expect(send).toHaveBeenCalledOnce();
    expect(authorize).toHaveBeenCalledExactlyOnceWith(first, target, expect.any(AbortSignal));
  });
  it('cancels a stalled call on its deadline and forwards only typed failures', async () => {
    const { client, calls, clock } = setup();
    const bind = vi.fn();
    const job = calls.request(
      client,
      async (_client, abort) => {
        abort.addEventListener('abort', bind);
        await new Promise(() => {});
      },
      { timeout },
    );
    clock.advance(timeout);
    await expect(job).rejects.toMatchObject({ code: 'mcp.tool_timeout' });
    expect(bind).toHaveBeenCalledOnce();
    await expect(
      calls.request(
        client,
        async () => {
          throw new Error('private details');
        },
        { timeout },
      ),
    ).rejects.toMatchObject({ code: 'mcp.not_running' });
    await expect(
      calls.request(
        client,
        async () => {
          throw new KodaError('mcp.tool_changed');
        },
        { timeout },
      ),
    ).rejects.toMatchObject({ code: 'mcp.tool_changed' });
  });
  it('L15 §4.5 R5859: the time in which the person has the question is not the time of the server', async () => {
    const { client, clock, elicit, authorize } = setup();
    const since = clock.now();
    let answered: number | null = null;
    const waitedMs = (runId: string) =>
      runId === first.runId ? (answered ?? clock.now()) - since : 0;
    const calls = createRequests(clock, { elicit, authorize, waitedMs });
    let done!: (value: string) => void;
    const reply = new Promise<string>((resolve) => {
      done = resolve;
    });
    const asked = calls.request(client, () => reply, { operation: first, timeout });
    const other = calls.request(client, () => new Promise(() => {}), {
      operation: second,
      timeout,
    });
    clock.advance(timeout);
    await expect(other).rejects.toMatchObject({ code: 'mcp.tool_timeout' });
    clock.advance(9 * 60_000);
    answered = clock.now();
    clock.advance(timeout - 1);
    done('booked');
    await expect(asked).resolves.toBe('booked');
    const slow = calls.request(client, () => new Promise(() => {}), { operation: first, timeout });
    clock.advance(timeout);
    await expect(slow).rejects.toMatchObject({ code: 'mcp.tool_timeout' });
  });
  it('fails immediately on cancellation and drops the matching peer context', async () => {
    const { client, calls, elicit } = setup();
    const ctrl = new AbortController();
    const job = calls.request(client, () => new Promise(() => {}), {
      timeout,
      signal: ctrl.signal,
      operation: first,
    });
    ctrl.abort();
    await expect(job).rejects.toMatchObject({ code: 'rpc.cancelled' });
    await calls.elicit(policy, client, params, signal);
    expect(elicit.mock.calls[0]?.[4]).toBeUndefined();
  });
});
