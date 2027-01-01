import { expect, it, vi } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { KodaError } from '../../kernel';
import { caller } from './fixture';
import { bind, hostLogin } from './host-signin.testing';

it('L05 AC 29 refuses a remote signin without a matching connection or callback authority', async () => {
  const f = await hostLogin(migratedTestDb());
  const forward = f.machine.forward;
  delete f.machine.forward;
  await expect(f.start()).rejects.toMatchObject({ code: 'host.offline' });
  if (!forward) throw new Error('missing fixture');
  f.machine.forward = forward;
  delete f.deps.signInNotice;
  await expect(f.start()).rejects.toMatchObject({ code: 'host.offline' });
  f.deps.signInNotice = f.notice;
  if (f.ws.target.kind !== 'host') throw new Error('missing host');
  f.ws.target.hostId = f.deps.ids.next('hst');
  await expect(f.start()).rejects.toMatchObject({ code: 'core.no_host' });
  f.ws.target.hostId = f.hostId;
  f.link().abort();
  await expect(f.start()).rejects.toMatchObject({ code: 'core.no_host' });
  expect(f.spawn).not.toHaveBeenCalled();
  expect(f.sample).not.toHaveBeenCalled();
  expect(f.forward).not.toHaveBeenCalled();
});

it('L05 AC 29 ignores bare, malformed, foreign, disputed and unreported listeners', async () => {
  const f = await hostLogin(migratedTestDb(), 'claude-cli');
  const { binding, ...bare } = f.listener();
  const valid = f.listener(5000);
  const wrongGroup = { ...f.listener(5001), binding: { ...binding, pgid: 315 } };
  const wrongRoot = { ...f.listener(5002), binding: { ...binding, rootPid: 312 } };
  const wrongHost = {
    ...f.listener(5003),
    binding: { ...binding, hostId: f.deps.ids.next('hst') },
  };
  const duplicate = f.listener(5004);
  await f.start();
  f.observations.push(
    bare,
    valid,
    wrongGroup,
    wrongRoot,
    wrongHost,
    duplicate,
    { ...duplicate, pid: 310 },
    f.listener(5005, '0.0.0.0'),
    f.listener(5006, '::'),
    f.listener(5007, '192.0.2.1'),
    f.listener(5008, 'localhost'),
    f.listener(5009, '::ffff:127.0.0.1'),
    f.listener(5010),
    f.listener(5010, '::1'),
    f.listener(5011),
    { ...bare, port: 5011 },
  );
  await f.tick();
  expect(f.forward).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ port: 5000 }));
  const lease = f.lastLease();
  f.sample.mockImplementationOnce(async (_pids, observe) => {
    observe?.(valid);
    return [1455];
  });
  await f.tick();
  expect(lease.close).toHaveBeenCalledOnce();
  expect(f.forward).toHaveBeenCalledOnce();
  f.observations.splice(
    0,
    f.observations.length,
    f.listener(0),
    f.listener(65536),
    f.listener(1.5),
  );
  await f.tick();
  expect(f.forward).toHaveBeenCalledOnce();
  expect(f.changed).not.toHaveBeenCalled();
  expect(f.notice).not.toHaveBeenCalled();
});

it('L05 AC 29 releases unconfirmed, mismatched or remapped binds without claiming success', async () => {
  const f = await hostLogin(migratedTestDb(), 'claude-cli');
  const close = vi.fn();
  const mismatch = [
    { bound: undefined },
    { localAddress: '0.0.0.0' },
    { request: {} },
    { localPort: 1456 },
  ];
  for (const details of mismatch) {
    f.forward.mockImplementationOnce(async (request) => {
      const receipt = bind(request);
      Object.assign(receipt, details, { close });
      return receipt;
    });
  }
  await f.start();
  f.observations.push(f.listener());
  for (let i = 0; i < mismatch.length; i++) await f.tick();
  expect(close).toHaveBeenCalledTimes(4);
  await f.tick();
  await f.tick();
  expect(f.forward).toHaveBeenCalledTimes(5);
  expect(f.notice).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ params: { port: 1455 } }),
  );
  expect(f.write).not.toHaveBeenCalled();
});

it.each([
  'exit',
  'terminal shutdown',
  'install shutdown',
  'disconnect',
  'replace',
  'stop',
  'flag',
  'remove',
] as const)(
  'L05 AC 29 closes the active forward and a late acquisition after %s',
  async (action) => {
    const f = await hostLogin(migratedTestDb(), 'claude-cli');
    const id = await f.start();
    const close = vi.fn();
    let resolve!: () => void;
    const wait = new Promise<void>((done) => {
      resolve = done;
    });
    f.forward.mockImplementation(async (request) => {
      if (request.port === 1456) await wait;
      return { ...bind(request), close };
    });
    f.observations.push(f.listener(), f.listener(1456));
    await f.tick();
    await f.tick();
    expect(f.forward).toHaveBeenCalledTimes(2);
    expect(close).not.toHaveBeenCalled();
    if (action === 'exit') f.finish(0);
    if (action === 'install shutdown') f.installs.close();
    if (action === 'terminal shutdown') await f.sessions.close();
    if (action === 'disconnect') f.link().abort();
    if (action === 'replace') await f.replace();
    if (action === 'stop') await f.sessions.service.killTerminal({ id }, caller);
    if (action === 'flag') {
      await f.installs.service.setFlag({ kind: 'claude-cli', enabled: false }, caller);
      expect(close).toHaveBeenCalledOnce();
    }
    if (action === 'remove') {
      f.observations.splice(0, 2);
      await f.tick();
    }
    await f.tick(0);
    expect(close).toHaveBeenCalledOnce();
    for (const [request] of f.forward.mock.calls) expect(request.signal.aborted).toBe(true);
    resolve();
    await f.tick(0);
    expect(close).toHaveBeenCalledTimes(2);
    await f.tick();
    expect(close).toHaveBeenCalledTimes(2);
    expect(f.forward).toHaveBeenCalledTimes(2);
    expect(f.notice).not.toHaveBeenCalled();
  },
);

it('L05 AC 29 drops stale observations and stale bind failures without overlapping polls', async () => {
  const f = await hostLogin(migratedTestDb(), 'claude-cli');
  await f.start();
  let resolve!: () => void;
  const wait = new Promise<void>((done) => {
    resolve = done;
  });
  f.sample.mockImplementationOnce(async (_pids, observe) => {
    observe?.(f.listener());
    await wait;
    return [1455];
  });
  await f.tick();
  await f.tick();
  expect(f.sample).toHaveBeenCalledOnce();
  resolve();
  await f.tick(0);
  expect(f.forward).not.toHaveBeenCalled();
  let reject!: (error: unknown) => void;
  f.forward.mockImplementationOnce(
    async () =>
      new Promise<never>((_yes, no) => {
        reject = no;
      }),
  );
  f.observations.push(f.listener());
  await f.tick();
  expect(f.forward).toHaveBeenCalledOnce();
  f.link().abort();
  reject(new KodaError('runtime.sign_in_port_busy'));
  await f.tick(0);
  expect(f.notice).not.toHaveBeenCalled();
  expect(f.changed).not.toHaveBeenCalled();
});

it('L05 AC 29 never samples a login without a valid process group', async () => {
  const f = await hostLogin(migratedTestDb(), 'claude-cli');
  f.proc.pgid = 0;
  f.observations.push(f.listener());
  await f.start();
  await f.tick();
  expect(f.forward).not.toHaveBeenCalled();
  expect(f.sample).not.toHaveBeenCalled();
});

it('L05 AC 29 rejects a sample when the host target changes during the read', async () => {
  const f = await hostLogin(migratedTestDb(), 'claude-cli');
  await f.start();
  const observation = f.listener();
  f.sample.mockImplementationOnce(async (_pids, observe) => {
    observe?.(observation);
    if (f.ws.target.kind === 'host') f.ws.target.hostId = f.deps.ids.next('hst');
    return [observation.port];
  });
  await f.tick();
  await f.tick();
  expect(f.sample).toHaveBeenCalledOnce();
  expect(f.forward).not.toHaveBeenCalled();
  expect(f.changed).not.toHaveBeenCalled();
});

it('L05 AC 29 a revoked credential cannot keep a live callback or start a replacement', async () => {
  const f = await hostLogin(migratedTestDb(), 'claude-cli');
  f.observations.push(f.listener());
  await f.start();
  await f.tick();
  expect(f.forward).toHaveBeenCalledOnce();
  const lease = f.lastLease();
  f.deps.db.conn.prepare('delete from runtime_authorizations where id=?').run(f.credentialId);
  f.observations.push(f.listener(1000));
  await f.tick();
  await f.tick();
  expect(lease.close).toHaveBeenCalledOnce();
  expect(f.forward).toHaveBeenCalledOnce();
  expect(f.sample).toHaveBeenCalledOnce();
});

it.each(['realpath', 'spawn'] as const)(
  'L05 AC 29 refuses a host change during %s',
  async (stage) => {
    const f = await hostLogin(migratedTestDb());
    const replace = () => {
      if (f.ws.target.kind === 'host') f.ws.target.hostId = f.deps.ids.next('hst');
    };
    if (stage === 'realpath') {
      f.ws.realpath = async (path) => {
        replace();
        return path;
      };
    } else {
      f.spawn.mockImplementationOnce(async () => {
        replace();
        return f.proc;
      });
    }
    await expect(f.start()).rejects.toMatchObject({ code: 'terminal.spawn_failed' });
    await f.tick();
    expect(f.spawn).toHaveBeenCalledTimes(stage === 'spawn' ? 1 : 0);
    expect(f.proc.kill).toHaveBeenCalledTimes(stage === 'spawn' ? 1 : 0);
    expect(f.sample).not.toHaveBeenCalled();
    expect(f.forward).not.toHaveBeenCalled();
  },
);
