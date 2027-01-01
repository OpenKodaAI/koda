import { it, expect, vi } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { PassThrough } from 'node:stream';
import { FakeClock, realClock } from '../../kernel';
import type { StreamingProcess, StreamingSpawner } from '../ports';
import { desktopListeners } from './terminal-listeners';
import { fakeSpawner } from '../testing';
function helper(name: 'darwin' | 'win32') {
  const processes: PassThrough[] = [];
  const write = vi.fn();
  const kill = vi.fn();
  const spawner: StreamingSpawner = {
    async spawn({ command }) {
      const output = new PassThrough();
      processes.push(output);
      if (command === '/bin/ps') output.end('12 1\n13 12\n14 1\n');
      if (command === '/usr/sbin/lsof')
        output.end('p14\ncprivate\nn*:1234\np13\ncvite\nn127.0.0.1:5123\n');
      const proc: StreamingProcess = {
        processId: 'test',
        pid: 1,
        pgid: null,
        output,
        write,
        kill,
        endInput: vi.fn(),
        stdin: null,
        stdout: null,
        stderr: null,
        stop: async () => ({ escalated: false }),
        exited: new Promise((resolve) =>
          output.on('end', () => resolve({ exitCode: 0, signal: null })),
        ),
      };
      return proc;
    },
  };
  return {
    processes,
    kill,
    write,
    probe: desktopListeners(name, spawner, new FakeClock(), {}, '/'),
  };
}
it('L20 AC 18: close after timeout joins the Windows helper until process cleanup completes', async () => {
  const clock = new FakeClock();
  const { spawner, children } = fakeSpawner(() => {});
  let release!: () => void;
  const cleanup = new Promise<void>((resolve) => (release = resolve));
  const probe = desktopListeners(
    'win32',
    {
      async spawn(req) {
        const proc = await spawner.spawn(req);
        return { ...proc, exited: proc.exited.finally(() => cleanup) };
      },
    },
    clock,
    {},
    '/',
  );
  const reading = expect(probe.sample([12])).rejects.toMatchObject({ code: 'tool.unavailable' });
  await new Promise<void>((resolve) => setImmediate(resolve));
  clock.advance(20_000);
  const joined = vi.fn();
  const closing = probe.close().then(joined);
  try {
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(children[0]?.signals).toEqual(['SIGKILL']);
    expect(joined).not.toHaveBeenCalled();
  } finally {
    release();
    await Promise.all([reading, closing]);
  }
  expect(joined).toHaveBeenCalledOnce();
});

it('L20 AC 18: a late macOS process listing cannot launch lsof after close', async () => {
  const { spawner, children } = fakeSpawner((child) => {
    if (child.request.command === '/usr/sbin/lsof') child.exit(1);
  });
  const probe = desktopListeners('darwin', spawner, new FakeClock(), {}, '/');
  const reading = probe.sample([12]);
  await new Promise<void>((resolve) => setImmediate(resolve));
  children[0]?.emit('12 1\n');
  children[0]?.exit(0);
  await probe.close();
  await expect(reading).rejects.toMatchObject({ code: 'tool.unavailable' });
  expect(children.map((child) => child.request.command)).toEqual(['/bin/ps']);
});

it('L20 AC 18: timeout without an explicit close still releases the Windows helper', async () => {
  const clock = new FakeClock();
  const { spawner, children } = fakeSpawner(() => {});
  const probe = desktopListeners('win32', spawner, clock, {}, '/');
  const reading = probe.sample([12]);
  await new Promise<void>((resolve) => setImmediate(resolve));
  clock.advance(19_999);
  expect(children[0]?.signals).toEqual([]);
  clock.advance(1);
  await expect(reading).rejects.toMatchObject({ code: 'tool.unavailable' });
  expect(children[0]?.signals).toEqual(['SIGKILL']);
});

it('L20 AC 18: macOS filters lsof by descendant PID, even if the helper returns more', async () => {
  const { probe } = helper('darwin');
  expect(await probe.sample([12])).toEqual([{ pid: 13, label: 'vite', port: 5123 }]);
});
it('L20 AC 18: Windows keeps a single helper and closes it when idle', async () => {
  const { probe, processes, kill, write } = helper('win32');
  for (const records of [[{ pid: 12, port: 4321, label: 'node' }], []]) {
    const pending = probe.sample([12]);
    await new Promise<void>((resolve) => setImmediate(resolve));
    processes[0]?.write(JSON.stringify(records) + '\n');
    expect(await pending).toEqual(records);
  }
  expect(processes).toHaveLength(1);
  expect(write).toHaveBeenCalledTimes(2);
  probe.close();
  expect(kill).toHaveBeenCalled();
});

// The Linux and Windows CI images include PowerShell. The two Windows queries are replaced by
// functions of the same name, so the helper itself runs unchanged.
const powershell = process.platform === 'win32' ? 'powershell.exe' : 'pwsh';
const available = spawnSync(powershell, ['-NoProfile', '-Command', 'exit 0']).status === 0;
const processList = `
function Get-CimInstance {
  $start=[DateTime]'2026-12-01'
  $row={ param($id,$parent,$name,$minute)
    [pscustomobject]@{ProcessId=$id;ParentProcessId=$parent;Name=$name;CreationDate=$start.AddMinutes($minute)} }
  & $row 100 50 'pwsh.exe' 60
  & $row 101 100 'node.exe' 61
  & $row 102 101 'vite.exe' 61
  & $row 200 100 'server.exe' 5
  & $row 201 200 'worker.exe' 70
}
function Get-NetTCPConnection {
  foreach ($pair in @(100,1), @(102,5173), @(200,8080), @(201,8081), @(999,9000)) {
    [pscustomobject]@{OwningProcess=$pair[0];LocalPort=$pair[1]}
  }
}
`;
it.runIf(available)(
  'R4084: a process that is older than the terminal keeps its ports when Windows reuses a PID',
  async () => {
    const { spawner, children } = processes((args) => [
      powershell,
      // The made-up tables stand in for the modules of Windows.
      args.map((arg) => arg.replace(/^Import-Module .*$/m, processList)),
    ]);
    const probe = desktopListeners('win32', spawner, new FakeClock(), {}, '/');
    try {
      expect(await probe.sample([100])).toEqual([
        { pid: 100, port: 1, label: 'pwsh.exe' },
        { pid: 102, port: 5173, label: 'vite.exe' },
      ]);
      // A listener that is missing from the process list does not void the sample.
      expect(await probe.sample([100, 999])).toHaveLength(2);
    } finally {
      await probe.close();
    }
    expect(children).toHaveLength(1);
  },
);

it.runIf(process.platform === 'win32')(
  'R4839: reads the ports of a real process tree on Windows',
  async () => {
    const server = createServer();
    await once(server.listen(0, '127.0.0.1'), 'listening');
    const { port } = server.address() as AddressInfo;
    const { spawner } = processes((args, command, own) => [command, args, own]);
    const env = { SystemRoot: process.env['SystemRoot'] ?? 'C:\\Windows' };
    const probe = desktopListeners('win32', spawner, realClock, env, tmpdir());
    try {
      expect(await probe.sample([process.pid])).toContainEqual(
        expect.objectContaining({ pid: process.pid, port }),
      );
    } finally {
      await probe.close();
      server.close();
    }
  },
  60_000,
);

/** Real processes, each started as `as` says. Without an environment they get the one of the test. */
function processes(
  as: (
    args: string[],
    command: string,
    env: Record<string, string>,
  ) => [string, string[], Record<string, string>?],
) {
  const children: ReturnType<typeof spawn>[] = [];
  const spawner: StreamingSpawner = {
    async spawn({ command, args = [], env }) {
      const [program, given, own] = as([...args], command, { ...env });
      const child = spawn(program, given, own ? { env: own } : {});
      children.push(child);
      return {
        processId: 'test',
        pid: child.pid ?? 1,
        pgid: null,
        output: child.stdout,
        write: (data) => void child.stdin.write(data),
        kill: () => void child.kill('SIGKILL'),
        endInput: () => void child.stdin.end(),
        stdin: null,
        stdout: null,
        stderr: null,
        stop: async () => ({ escalated: false }),
        exited: new Promise((resolve) =>
          child.on('exit', (exitCode) => resolve({ exitCode, signal: null })),
        ),
      };
    },
  };
  return { spawner, children };
}
