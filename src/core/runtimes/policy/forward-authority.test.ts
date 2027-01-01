import { PassThrough } from 'node:stream';
import { expect, it, vi, onTestFinished } from 'vitest';
import { forwarded } from '../../../../test/fixtures/m6-forward';
import { openForwardedRuntimeBridge, type ForwardReservation } from './index';

const blocked = { code: 'runtime.blocked_by_policy' };
type Peer = ReturnType<typeof forwarded>;
function allocated(p: Peer, endpoint: unknown) {
  const reservation: ForwardReservation = {
    channel: p.channel,
    endpoint,
    signal: p.lease.signal,
    close: p.close,
    stageToken: async () => {},
  };
  p.replace(reservation);
  return reservation;
}

it('L05 AC 22 refuses a local or mismatched process, owner, agent and host before any request', async () => {
  const p = forwarded();
  const { start, channel } = p.deps;
  for (const override of [
    { processId: 'prc_wrong' },
    { namespace: 'other' },
    { start: { ...start } },
    { start: { ...start, agentId: 'other' } },
    { channel: { ...channel } },
    { owner: () => null },
  ]) {
    await expect(openForwardedRuntimeBridge({ ...p.deps, ...override })).rejects.toMatchObject(
      blocked,
    );
  }
  const root = channel.runRoot;
  for (const runRoot of ['relative', root + '\r', root + '\n', root + '\0']) {
    Object.assign(channel, { runRoot });
    await expect(openForwardedRuntimeBridge(p.deps)).rejects.toMatchObject(blocked);
  }
  Object.assign(channel, { runRoot: root });
  start.workspace = p.f.workspace;
  await expect(openForwardedRuntimeBridge(p.deps)).rejects.toMatchObject(blocked);
  expect(p.reserve).not.toHaveBeenCalled();
});

it.each([
  { host: '0.0.0.0', port: 1234 },
  { host: '127.0.0.1', port: 0 },
  { host: '127.0.0.1', port: 65536 },
  { host: '127.0.0.1', port: 1, socketPath: '/unused' },
  { socketPath: '/elsewhere' },
])(
  'L05 AC 22 rejects malformed or unsupported TCP grant %j without staging a key',
  async (endpoint) => {
    const p = forwarded();
    p.reserve
      .mockResolvedValueOnce('refused')
      .mockImplementationOnce(async () => allocated(p, endpoint));
    await expect(openForwardedRuntimeBridge(p.deps)).rejects.toMatchObject(blocked);
    expect(p.close).toHaveBeenCalledOnce();
    expect(p.writes()).toBe(0);
  },
);

it('L05 AC 22 never retries a broken transport or substitutes another socket', async () => {
  const p = forwarded();
  p.reserve.mockRejectedValueOnce(new Error('private transport failure'));
  await expect(openForwardedRuntimeBridge(p.deps)).rejects.toMatchObject({
    code: 'runtime.hook_unreachable',
  });
  expect(p.reserve).toHaveBeenCalledOnce();
  const q = forwarded();
  q.reserve.mockImplementationOnce(async () => allocated(q, { socketPath: '/different.sock' }));
  await expect(openForwardedRuntimeBridge(q.deps)).rejects.toMatchObject(blocked);
  expect(q.reserve).toHaveBeenCalledOnce();
  expect(q.close).toHaveBeenCalledOnce();
});

it('L05 AC 22 rejects a late reservation after revocation and refuses early pending streams', async () => {
  const p = forwarded();
  const early = new PassThrough();
  p.reserve.mockImplementationOnce(async (target, accept) => {
    const reservation = allocated(p, target);
    accept(reservation, target, early);
    p.controller.abort();
    return reservation;
  });
  await expect(openForwardedRuntimeBridge(p.deps)).rejects.toMatchObject(blocked);
  expect(early.destroyed).toBe(true);
  expect(p.close).toHaveBeenCalledOnce();
  expect(p.writes()).toBe(0);
});

it('L05 AC 22 cannot downgrade after permission changes during an explicit refusal', async () => {
  const p = forwarded();
  p.reserve.mockImplementationOnce(async () => {
    p.deps.owner.mockReturnValue(null);
    return 'refused';
  });
  await expect(openForwardedRuntimeBridge(p.deps)).rejects.toMatchObject(blocked);
  expect(p.reserve).toHaveBeenCalledOnce();
});

it('L05 AC 22 rechecks the reservation after private staging and rejects use before the binding is ready', async () => {
  const p = forwarded();
  const early = new PassThrough();
  p.reserve.mockImplementationOnce(async (target, accept) => {
    const lease = allocated(p, target);
    lease.stageToken = async () => {
      accept(lease, target, early);
      p.replace({ ...lease });
    };
    return lease;
  });
  await expect(openForwardedRuntimeBridge(p.deps)).rejects.toMatchObject(blocked);
  expect(early.destroyed).toBe(true);
  expect(p.close).toHaveBeenCalledOnce();
});

it('L05 AC 22 rejects channel and stream reuse, including a different reservation of the same port', async () => {
  const p = forwarded();
  p.reserve.mockResolvedValueOnce('refused');
  const bridge = await openForwardedRuntimeBridge(p.deps);
  onTestFinished(bridge.close);
  await expect(openForwardedRuntimeBridge(p.deps)).rejects.toMatchObject(blocked);
  const receive = p.receive();
  const lease = p.channel.reservation;
  if (!lease || !receive) throw new Error('Expected a live forward');
  for (const [candidate, endpoint] of [
    [{ ...lease }, lease.endpoint],
    [lease, { host: '127.0.0.1', port: 0 }],
    [lease, { host: '::1', port: Number(bridge.args[1]) }],
  ] as const) {
    const socket = new PassThrough();
    receive(candidate, endpoint, socket);
    expect(socket.destroyed).toBe(true);
  }
  const refused = new PassThrough();
  p.reserve.mock.calls[0]?.[1](lease, lease.endpoint, refused);
  expect(refused.destroyed).toBe(true);
  const pending = new PassThrough();
  receive(lease, lease.endpoint, pending);
  expect(pending.destroyed).toBe(false);
  receive(lease, lease.endpoint, pending);
  expect(pending.destroyed).toBe(true);
  p.replace({ ...lease });
  await expect(bridge.check()).rejects.toMatchObject(blocked);
  const late = new PassThrough();
  receive(lease, lease.endpoint, late);
  expect(late.destroyed).toBe(true);
  await bridge.close();
  expect(p.close).toHaveBeenCalledOnce();
  await expect(openForwardedRuntimeBridge(p.deps)).rejects.toMatchObject(blocked);
});

it.each(['link', 'lease', 'controller'] as const)(
  'L05 AC 22 closes unauthenticated pending streams on %s cancellation',
  async (signal) => {
    const p = forwarded();
    p.reserve.mockResolvedValueOnce('refused');
    const bridge = await openForwardedRuntimeBridge(p.deps);
    const lease = p.channel.reservation;
    if (!lease) throw new Error('Expected a live forward');
    const pending = new PassThrough();
    p.receive()?.(lease, lease.endpoint, pending);
    expect(pending.destroyed).toBe(false);
    p[signal].abort();
    await vi.waitFor(() => expect(p.close).toHaveBeenCalledOnce());
    expect(pending.destroyed).toBe(true);
    await bridge.close();
    expect(p.f.clock.pendingTimers()).toBe(0);
  },
);

it('L05 AC 22 revokes exactly once on a stale owner even if the same channel subsequently reappears', async () => {
  const p = forwarded();
  p.reserve.mockResolvedValueOnce('refused');
  const bridge = await openForwardedRuntimeBridge(p.deps);
  const lease = p.channel.reservation;
  if (!lease) throw new Error('Expected a live forward');
  p.deps.owner.mockReturnValueOnce(null);
  const first = new PassThrough();
  p.receive()?.(lease, lease.endpoint, first);
  expect(first.destroyed).toBe(true);
  const second = new PassThrough();
  p.receive()?.(lease, lease.endpoint, second);
  expect(second.destroyed).toBe(true);
  await expect(bridge.check()).rejects.toMatchObject(blocked);
  expect(p.close).toHaveBeenCalledOnce();
});

it('L05 AC 22 stops pending private staging on revocation and discards its late result', async () => {
  const p = forwarded();
  let release!: () => void;
  const staging = vi.fn(async (_signal: AbortSignal) => {
    await new Promise<void>((done) => {
      release = done;
    });
  });
  p.reserve.mockImplementationOnce(async (target) => {
    const lease = allocated(p, target);
    lease.stageToken = async (_path, _value, signal) => staging(signal);
    return lease;
  });
  const result = openForwardedRuntimeBridge(p.deps);
  await vi.waitFor(() => expect(staging).toHaveBeenCalledOnce());
  p.link.abort();
  expect(staging.mock.calls[0]?.[0].aborted).toBe(true);
  expect(p.close).toHaveBeenCalledOnce();
  release();
  await expect(result).rejects.toMatchObject(blocked);
  expect(p.close).toHaveBeenCalledOnce();
});

it('L05 AC 22 cleans up a failed private write without exposing the host error or attempting fallback', async () => {
  const p = forwarded();
  p.reserve.mockImplementationOnce(async (target) => {
    const lease = allocated(p, target);
    lease.stageToken = async () => {
      throw new Error('untrusted peer diagnostic');
    };
    return lease;
  });
  await expect(openForwardedRuntimeBridge(p.deps)).rejects.toMatchObject({
    code: 'runtime.hook_unreachable',
    message: 'runtime.hook_unreachable',
  });
  expect(p.reserve).toHaveBeenCalledOnce();
  expect(p.close).toHaveBeenCalledOnce();
});

it('L05 AC 22 converts a failed consent lookup to a policy error without starting the host', async () => {
  const p = forwarded();
  p.deps.owner.mockImplementationOnce(() => {
    throw new Error('untrusted owner diagnostic');
  });
  await expect(openForwardedRuntimeBridge(p.deps)).rejects.toMatchObject(blocked);
  expect(p.reserve).not.toHaveBeenCalled();
});

it('L05 AC 36 binds the reservation to verified mediation for the exact installation', async () => {
  const p = forwarded('claude-cli', true, 'handler');
  await expect(openForwardedRuntimeBridge(p.deps)).rejects.toMatchObject(blocked);
  expect(p.reserve).not.toHaveBeenCalled();
  const q = forwarded();
  q.reserve.mockResolvedValueOnce('refused');
  const bridge = await openForwardedRuntimeBridge(q.deps);
  Object.assign(q.channel, { mediation: 'none' });
  await expect(bridge.check()).rejects.toMatchObject(blocked);
  expect(q.close).toHaveBeenCalledOnce();
});
