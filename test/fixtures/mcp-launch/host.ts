import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { KodaError } from '../../../src/core/kernel';
import { posixSteps, type HostLaunchDeps } from '../../../src/core/mcp';

type Machine = Awaited<ReturnType<HostLaunchDeps['machine']>>;

/** A folder of this computer as the host of a server, with only its own programs. */
export function fakeMachine(home: string): Machine {
  const env = { HOME: home, PATH: `${join(home, 'bin')}:/usr/bin:/bin` };
  return {
    root: join(home, '.koda/n/one/mcp'),
    noSandbox: () => null,
    managed: () => Promise.resolve(undefined),
    path: posix,
    steps: posixSteps(
      (text, args, { signal }) =>
        new Promise((done, fail) => {
          execFile('/bin/sh', ['-c', text, 'sh', ...args], { env, signal }, (error, stdout) => {
            if (error) fail(new KodaError('mcp.install_failed'));
            else done(stdout);
          });
        }),
    ),
    realpath: (path) => realpath(path).catch(() => null),
    isFile: (path) =>
      stat(path).then(
        (found) => found.isFile(),
        () => false,
      ),
    read: (path) => readFile(path),
    sha256: async (path) =>
      createHash('sha256')
        .update(await readFile(path))
        .digest('hex'),
    write: (path, bytes) => writeFile(path, bytes, { mode: 0o600, flag: 'wx' }),
    async spawn(server) {
      const child = spawn(server.command, server.args, {
        cwd: server.cwd,
        env: { ...env, ...server.env },
      });
      await once(child, 'spawn');
      const exited = once(child, 'exit').then(([exitCode]) => ({
        exitCode: exitCode as number | null,
        signal: null,
      }));
      return {
        child: {
          processId: 'prc_01JF0000000000000000000000',
          pid: child.pid ?? 0,
          stdin: child.stdin,
          stdout: child.stdout,
          stderr: child.stderr,
          exited,
          kill: (name) => void child.kill(name),
          async stop() {
            child.kill('SIGKILL');
            await exited;
            return { escalated: true };
          },
        },
        lost: exited.then(() => false),
      };
    },
  };
}
