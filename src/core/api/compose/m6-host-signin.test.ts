import { expect, it, vi, onTestFinished } from 'vitest';
import { MAX_SIGN_IN_PORTS, TerminalViewSchema } from '@koda/contracts/entities/terminals';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { signInPeer } from '../../../../test/fixtures/m6-host-login';
import { KodaError } from '../../kernel';
import * as runtimes from '../../runtimes';
import { desktopFixture } from './m4-fixture';
import * as terminalArea from './terminals';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));

async function signIn(kind: 'claude-cli' | 'codex') {
  const { kernel, host, caller } = await signInPeer(kind);
  const terminals = vi.spyOn(terminalArea, 'composeTerminals').mockReturnValueOnce(host.sessions);
  const installs = vi.spyOn(runtimes, 'createRuntimeInstalls');
  onTestFinished(() => {
    terminals.mockRestore();
    installs.mockRestore();
  });
  const app = await desktop();
  const ports = installs.mock.calls.find(([deps]) => deps.terminals === host.sessions)?.[0];
  if (!ports?.signInNotice || !ports.signInNoticeCleared)
    throw new Error('Missing sign-in notice delivery');
  // Keep the production callbacks while providing the host and its PTY from the isolated peer.
  host.deps.signInNotice = ports.signInNotice;
  const clear = vi.fn(ports.signInNoticeCleared);
  host.deps.signInNoticeCleared = clear;
  const id = await host.start();
  const read = async () => (await app.client.code.listTerminals({})).find((row) => row.id === id);

  return { kernel, host, caller, id, read, clear, notice: ports.signInNotice };
}

it('L05 AC 29: a failed clear retries after recovery and listener loss without reopening the forward', async () => {
  const { host, read, clear } = await signIn('codex');
  host.forward
    .mockRejectedValueOnce(new KodaError('runtime.sign_in_port_busy'))
    .mockRejectedValueOnce(new KodaError('runtime.sign_in_port_busy'));
  host.observations.push(host.listener(), host.listener(65535));
  await host.tick();
  const busy = async () => (await read())?.signInNotices?.map((n) => n.params.port) ?? [];
  expect(await busy()).toEqual([1455, 65535]);
  const unavailable = () => {
    throw new Error('Temporary delivery failure');
  };
  clear.mockImplementationOnce(unavailable).mockImplementationOnce(unavailable);
  host.observations.pop();
  await host.tick();
  const recovered = host.lastLease();
  expect(clear).toHaveBeenCalledTimes(2);
  await host.tick();
  expect(await busy()).toEqual([]);
  expect(recovered.close).not.toHaveBeenCalled();
  expect(host.forward).toHaveBeenCalledTimes(3);
  expect(clear).toHaveBeenCalledTimes(4);
  await host.tick();
  expect(clear).toHaveBeenCalledTimes(4);
});

it('L20 AC 38: callback churn cannot overfill the terminal view while a notice is pending', async () => {
  const { host, read, clear } = await signIn('claude-cli');
  host.forward.mockRejectedValue(new KodaError('runtime.sign_in_port_busy'));
  for (let n = 1; n <= MAX_SIGN_IN_PORTS; n++) host.observations.push(host.listener(2000 + n));
  await host.tick();
  expect((await read())?.signInNotices).toHaveLength(MAX_SIGN_IN_PORTS);
  clear.mockImplementationOnce(() => {
    throw new Error('Temporary delivery failure');
  });
  host.observations[0] = host.listener(65535);
  await host.tick();
  expect(TerminalViewSchema.safeParse(await read()).success).toBe(true);
  await host.tick();
  const ports = (await read())?.signInNotices?.map((n) => n.params.port);
  expect(ports).toHaveLength(MAX_SIGN_IN_PORTS);
  expect(ports).not.toContain(2001);
  expect(ports).toContain(65535);
});

it.each(['claude-cli', 'codex'] as const)(
  'L05 AC 29, L20 AC 38: %s shows busy callback ports on its live desktop terminal and retires them separately',
  async (kind) => {
    const { kernel, host, caller, id, read, notice } = await signIn(kind);
    const both = [1455, 65535];
    for (const port of both) {
      host.forward.mockRejectedValueOnce(new KodaError('runtime.sign_in_port_busy'));
      host.observations.push(host.listener(port, '::1', 314));
    }
    const before = kernel.feed.head();
    await host.tick();
    const expected = both.map((port) => ({
      code: 'runtime.sign_in_port_busy' as const,
      params: {
        port,
        ...(kind === 'codex' ? { deviceCommand: 'codex login --device-auth' as const } : {}),
      },
    }));
    const [first] = expected;
    if (!first) throw new Error('Missing callback fixture');
    const row = await read();
    expect(row?.signInNotices).toEqual(expected);
    expect(kernel.feed.head()).toBeGreaterThan(before);
    const seq = kernel.feed.head();
    notice({ terminalId: id, ...first });
    expect(kernel.feed.head()).toBe(seq);
    expect(
      await host.sessions.service.listTerminals({}, { ...caller, principal: 'device:peer' }),
    ).toEqual([]);
    for (const params of [{ port: 0 }, { port: 65536 }, { port: 1455, deviceCommand: 'unknown' }]) {
      expect(
        TerminalViewSchema.safeParse({
          ...row,
          signInNotices: [{ code: 'runtime.sign_in_port_busy', params }],
        }).success,
      ).toBe(false);
    }
    expect(TerminalViewSchema.safeParse({ ...row, kind: 'user' }).success).toBe(false);
    expect(TerminalViewSchema.safeParse({ ...row, signInNotices: [first, first] }).success).toBe(
      false,
    );
    host.forward.mockRejectedValueOnce(new KodaError('runtime.sign_in_port_busy'));
    await host.tick();
    expect((await read())?.signInNotices).toEqual([first]);
    expect(kernel.feed.head()).toBeGreaterThan(seq);
    host.finish(1);
    await host.tick(0);
    notice({ terminalId: id, ...first });
    expect(await read()).toMatchObject({ state: 'exited' });
    expect((await read())?.signInNotices).toBeUndefined();
    expect(host.write).not.toHaveBeenCalled();
    expect(host.put).not.toHaveBeenCalled();
  },
);
