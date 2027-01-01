import { execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { expect } from 'vitest';
import { shellQuote } from '../../src/core/sandbox';
import type { ProcessHandle, SpawnOpts } from '../../src/core/workspace';

export const cwd = '/tmp/peer/repo';
const endpoint = ['-F', '/tmp/peer/.ssh/config', 'forge.invalid'];

export function assertContainer() {
  expect(process.platform).toBe('linux');
  expect(Object.keys(networkInterfaces())).toEqual(['lo']);
  expect(existsSync('/run/koda-ssh-fixture')).toBe(true);
}

export function remote(command: string) {
  assertContainer();
  return execFileSync('ssh', ['-T', ...endpoint, command], {
    encoding: 'utf8',
    timeout: 4000,
  }).trim();
}

export function channel(file: string, args: readonly string[], opts: SpawnOpts): ProcessHandle {
  assertContainer();
  expect(['git', 'tmux']).toContain(file);
  const control = file === 'tmux' && ['has-session', 'kill-session'].includes(args[0] ?? '');
  expect(opts.cwd).toBe(control ? '/' : cwd);
  expect(opts.env).not.toHaveProperty('SSH_AUTH_SOCK');
  expect(opts.env).not.toHaveProperty('HOME');
  expect(opts.sandboxed).not.toBe(true);
  const env = {
    PATH: '/fixture/bin:/tools:/usr/bin',
    HOME: '/tmp/peer',
    TERM: 'xterm-256color',
    ...opts.env,
  };
  const argv = ['env', '-i', ...Object.entries(env).map(([k, v]) => k + '=' + v), file, ...args];
  const command = 'cd ' + shellQuote(opts.cwd) + ' && exec ' + argv.map(shellQuote).join(' ');
  const child = spawn('ssh', [opts.pty ? '-tt' : '-T', ...endpoint, command], {
    env: { PATH: '/usr/bin', TERM: 'xterm-256color' },
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  const exited = new Promise<Awaited<ProcessHandle['exited']>>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (exitCode, signal) => resolve({ exitCode, signal }));
  });
  const cancel = () => {
    child.kill('SIGKILL');
  };
  opts.signal.addEventListener('abort', cancel, { once: true });
  void exited.then(() => opts.signal.removeEventListener('abort', cancel), cancel);
  if (opts.signal.aborted) cancel();
  if (!opts.pty && opts.stdin !== 'pipe') child.stdin.end(opts.stdin);
  return {
    pid: child.pid ?? 0,
    pgid: null,
    output: child.stdout,
    exited,
    write(data) {
      child.stdin.write(data);
    },
    endInput() {
      child.stdin.end();
    },
    kill(signal) {
      child.kill(signal);
    },
    ...(opts.pty
      ? {
          pty: {
            pause() {
              child.stdout.pause();
            },
            resume() {
              child.stdout.resume();
            },
            resize() {
              throw new Error('unexpected resize');
            },
            snapshot: async () => ({ seq: 0, data: '' }),
          },
        }
      : {}),
  };
}
