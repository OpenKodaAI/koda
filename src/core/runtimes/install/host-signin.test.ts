import fs from 'node:fs';
import { expect, it, onTestFinished, vi } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { KodaError } from '../../kernel';
import { caller } from './fixture';
import { bind, hostLogin } from './host-signin.testing';

it('L05 AC 29 / L20 AC 38 forwards only the live host login and probes after exit without reading the config', async () => {
  const sync = vi.spyOn(fs, 'readFileSync');
  const asyncRead = vi.spyOn(fs.promises, 'readFile');
  onTestFinished(() => {
    sync.mockRestore();
    asyncRead.mockRestore();
  });
  const f = await hostLogin(migratedTestDb());
  const config = f.root + '/cli/' + f.credentialId;
  expect(f.mkdir).toHaveBeenCalledExactlyOnceWith(config, 0o700);
  if (process.platform !== 'win32') expect(f.mode(config)).toBe(0o700);
  const id = await f.start();
  expect(f.forward).not.toHaveBeenCalled();
  expect(f.sessions.current(id)).toMatchObject({ kind: 'signin', hostId: f.hostId });
  expect(f.exec).not.toHaveBeenCalled();
  expect(f.spawn).toHaveBeenCalledExactlyOnceWith(
    // A host takes no variable for the folder of a program: `env` puts it there.
    ['/usr/bin/env', `CODEX_HOME=${config}`, '/bin/codex', 'login'],
    expect.objectContaining({ env: { TERM: 'xterm-256color' } }),
  );
  expect(f.probe).toHaveBeenCalledOnce();
  f.proc.output.write('http://localhost:3210');
  await f.tick();
  expect(f.sample).toHaveBeenCalledExactlyOnceWith([313], expect.any(Function));
  expect(f.forward).not.toHaveBeenCalled();
  f.observations.push(f.listener());
  await f.tick(999);
  expect(f.forward).not.toHaveBeenCalled();
  await f.tick(1);
  expect(f.forward).toHaveBeenCalledExactlyOnceWith({
    owner: 'sign-in',
    hostId: f.hostId,
    terminalId: id,
    rootPid: 313,
    pgid: 313,
    pid: 313,
    port: 1455,
    address: '127.0.0.1',
    connection: f.link().signal,
    signal: expect.any(AbortSignal),
  });
  const lease = f.lastLease();
  expect(lease.close).not.toHaveBeenCalled();
  expect(f.changed).not.toHaveBeenCalled();
  expect(f.sessions.ports()).toEqual([]);
  expect(f.sessions.listeners()).toEqual([]);
  f.exit(0);
  await f.tick(0);
  expect(lease.close).toHaveBeenCalledOnce();
  expect(f.probe).toHaveBeenCalledOnce();
  f.proc.output.end();
  await f.tick(0);
  expect(f.probe).toHaveBeenCalledTimes(2);
  expect(f.probe).toHaveBeenLastCalledWith(
    'codex',
    expect.objectContaining({
      env: expect.objectContaining({ CODEX_HOME: config }),
    }),
  );
  expect(f.put).not.toHaveBeenCalled();
  expect(f.read).not.toHaveBeenCalled();
  expect(f.readFile).not.toHaveBeenCalled();
  const reads = [...sync.mock.calls, ...asyncRead.mock.calls].map(([path]) => String(path));
  expect(reads.filter((path) => path.includes(config))).toEqual([]);
  await f.tick();
  expect(f.sample).toHaveBeenCalledTimes(2);
  for (const result of f.scratch.mock.results) expect(result.value.close).toHaveBeenCalledOnce();
});

it.each(['claude-cli', 'codex'] as const)(
  'L05 AC 29 delivers one busy notice for %s and leaves the login input under user control',
  async (kind) => {
    const f = await hostLogin(migratedTestDb(), kind);
    const id = await f.start();
    f.forward
      .mockRejectedValueOnce(new KodaError('runtime.sign_in_port_busy'))
      .mockRejectedValueOnce(Object.assign(new Error('bind failed'), { code: 'EADDRINUSE' }));
    f.observations.push(f.listener(5241, '::1', 314));
    await f.tick();
    await f.tick();
    expect(f.cleared).not.toHaveBeenCalled();
    await f.tick();
    expect(f.cleared).toHaveBeenCalledExactlyOnceWith({ terminalId: id, port: 5241 });
    expect(f.forward).toHaveBeenCalledTimes(3);
    expect(f.forward).toHaveBeenCalledWith(
      expect.objectContaining({
        terminalId: id,
        address: '::1',
        port: 5241,
        pid: 314,
        pgid: 313,
      }),
    );
    expect(f.notice.mock.calls).toEqual([
      [
        {
          terminalId: id,
          code: 'runtime.sign_in_port_busy',
          params: {
            port: 5241,
            ...(kind === 'codex' ? { deviceCommand: 'codex login --device-auth' } : {}),
          },
        },
      ],
    ]);
    expect(f.write).not.toHaveBeenCalled();
    await f.sessions.service.writeTerminal({ id, data: 'test-input' }, caller);
    expect(f.write).toHaveBeenCalledExactlyOnceWith(Buffer.from('test-input'));
    f.finish(1);
    await f.tick(0);
    expect(f.probe).toHaveBeenCalledOnce();
    expect(f.proc.kill).not.toHaveBeenCalled();
  },
);

it('L05 AC 29 / L20 AC 38 keeps a reviewed host installer out of login callbacks', async () => {
  const f = await hostLogin(migratedTestDb());
  f.observations.push(f.listener());
  const {
    value: { terminalId },
  } = await f.installs.service.openInstaller({ kind: 'codex', hostId: f.hostId }, caller);
  await f.tick();
  expect(f.sessions.current(terminalId)).toMatchObject({ kind: 'signin', hostId: f.hostId });
  expect(f.spawn.mock.calls[0]?.[0]).toEqual(['/bin/sh', '-l']);
  expect(f.write).toHaveBeenCalledExactlyOnceWith(
    Buffer.from('curl -fsSL https://chatgpt.com/codex/install.sh | sh'),
  );
  expect(f.sample).not.toHaveBeenCalled();
  expect(f.forward).not.toHaveBeenCalled();
  expect(f.changed).not.toHaveBeenCalled();
});

it('L05 AC 29 replaces a port when its owning process changes and closes it on observation loss', async () => {
  const f = await hostLogin(migratedTestDb(), 'claude-cli');
  const leases: ReturnType<typeof bind>[] = [];
  f.forward.mockImplementation(async (request) => {
    const handle = bind(request);
    leases.push(handle);
    return handle;
  });
  await f.start();
  f.observations.push(f.listener(), f.listener(), f.listener(9555));
  await f.tick();
  await f.tick();
  expect(f.forward).toHaveBeenCalledTimes(2);
  f.observations.splice(0, 3, f.listener(1455, '127.0.0.1', 314));
  await f.tick();
  expect(leases[0]?.close).toHaveBeenCalledOnce();
  expect(leases[1]?.close).toHaveBeenCalledOnce();
  expect(leases[2]?.request.pid).toBe(314);
  f.sample.mockRejectedValueOnce(new KodaError('tool.unavailable'));
  await f.tick();
  expect(leases[2]?.close).toHaveBeenCalledOnce();
  await f.tick();
  expect(leases).toHaveLength(4);
  f.observations.splice(0, 1);
  await f.tick();
  expect(leases[3]?.close).toHaveBeenCalledOnce();
  expect(f.notice).not.toHaveBeenCalled();
  expect(f.cleared).not.toHaveBeenCalled();
});

it('L05 AC 29 sends a fresh notice only for a new listener and tolerates failures on another port', async () => {
  const f = await hostLogin(migratedTestDb(), 'claude-cli');
  const id = await f.start();
  f.observations.push(f.listener(), f.listener(65535));
  const close = vi.fn();
  f.forward.mockImplementation(async (request) => {
    if (request.port === 65535) throw new KodaError('runtime.sign_in_port_busy');
    return { ...bind(request), close };
  });
  await f.tick();
  await f.tick();
  expect(f.notice).toHaveBeenCalledExactlyOnceWith({
    terminalId: id,
    code: 'runtime.sign_in_port_busy',
    params: { port: 65535 },
  });
  expect(f.cleared).not.toHaveBeenCalled();
  f.observations.pop();
  await f.tick();
  expect(f.cleared).toHaveBeenCalledExactlyOnceWith({ terminalId: id, port: 65535 });
  f.observations.push(f.listener(65535));
  await f.tick();
  expect(f.notice).toHaveBeenCalledTimes(2);
  expect(close).not.toHaveBeenCalled();
  f.finish(1);
  await f.tick(0);
  expect(close).toHaveBeenCalledOnce();
});

it('L05 AC 29 clears only the recovered or retired port when two listeners are busy', async () => {
  const f = await hostLogin(migratedTestDb());
  const id = await f.start();
  f.observations.push(f.listener(), f.listener(1456));
  let recovered = false;
  f.forward.mockImplementation(async (request) => {
    if (recovered && request.port === 1455) return bind(request);
    throw new KodaError('runtime.sign_in_port_busy');
  });
  await f.tick();
  expect(f.notice.mock.calls.map(([m]) => m.params.port)).toEqual([1455, 1456]);
  recovered = true;
  await f.tick();
  await f.tick();
  expect(f.notice).toHaveBeenCalledTimes(2);
  expect(f.cleared).toHaveBeenCalledExactlyOnceWith({ terminalId: id, port: 1455 });
  f.observations.pop();
  await f.tick();
  expect(f.cleared).toHaveBeenCalledTimes(2);
  expect(f.cleared).toHaveBeenLastCalledWith({ terminalId: id, port: 1456 });
  expect(f.write).not.toHaveBeenCalled();
});

it('L05 AC 29 stops live forwards when the host stops supporting listener ownership', async () => {
  const f = await hostLogin(migratedTestDb());
  await f.start();
  f.observations.push(f.listener());
  await f.tick();
  const lease = f.lastLease();
  f.ws.capabilities.listeningPorts = false;
  await f.tick();
  expect(lease.close).toHaveBeenCalledOnce();
  expect(f.sample).toHaveBeenCalledOnce();
  expect(f.forward).toHaveBeenCalledOnce();
});

it('L05 AC 29 limits active callbacks and retires all ports on a missed sample', async () => {
  const f = await hostLogin(migratedTestDb());
  const close = vi.fn().mockImplementationOnce(() => {
    throw new Error('Release failed');
  });
  f.forward.mockImplementation(async (request) => ({ ...bind(request), close }));
  await f.start();
  f.observations.push(...Array.from({ length: 33 }, (_, index) => f.listener(3000 + index)));
  await f.tick();
  expect(f.forward).toHaveBeenCalledTimes(32);
  let resolve!: () => void;
  const stalled = new Promise<void>((done) => {
    resolve = done;
  });
  f.sample.mockImplementationOnce(async () => {
    await stalled;
    return [];
  });
  await f.tick();
  expect(close).not.toHaveBeenCalled();
  await f.tick();
  expect(close).toHaveBeenCalledTimes(32);
  expect(f.sample).toHaveBeenCalledTimes(2);
  resolve();
  await f.tick(0);
  expect(f.forward).toHaveBeenCalledTimes(32);
});
