import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { SpawnRequest } from '../../processes';
import { UserAgent } from './agents';
import { Pageant, pageantProgram } from './pageant';
import type { ProxyRunner } from './transport';

const identities = (agent: Pageant | UserAgent) =>
  new Promise<{ failed: boolean; count: number }>((resolve) =>
    agent.getIdentities((error, keys) =>
      resolve({ failed: Boolean(error), count: keys?.length ?? 0 }),
    ),
  );

/** Stands for `pagent.exe`: an answer without a key, or the code that says Pageant is not there. */
function runner(script: string, seen: SpawnRequest[] = []): ProxyRunner {
  const start = (request: SpawnRequest) => {
    seen.push(request);
    const child = spawn(process.execPath, ['-e', script], { stdio: ['pipe', 'pipe', 'ignore'] });
    const exited = new Promise<{ exitCode: number | null; signal: string | null }>((resolve) =>
      child.once('exit', (exitCode, signal) => resolve({ exitCode, signal })),
    );
    return Promise.resolve({
      processId: '1',
      pid: child.pid ?? 0,
      kill: (signal?: 'SIGTERM' | 'SIGKILL') => void child.kill(signal),
      exited,
      stdin: child.stdin,
      stdout: child.stdout,
      stderr: null,
      stop: () => Promise.resolve({ escalated: false }),
    });
  };
  return { spawner: { spawn: start }, env: () => ({ A: 'allowed' }), cwd: '/', platform: 'win32' };
}

it('starts the program that is outside the archive of a packaged app', () => {
  const inside = join('app.asar', 'node_modules', 'ssh2');
  expect(pageantProgram(join('Koda', inside))).toBe(
    join('Koda', 'app.asar.unpacked', 'node_modules', 'ssh2', 'util', 'pagent.exe'),
  );
  // The file of the installed version of `ssh2`, so that a new one that moves it fails here.
  expect(existsSync(pageantProgram())).toBe(true);
});

it('gives Pageant one request and reads its answer', async () => {
  const seen: SpawnRequest[] = [];
  const answer =
    "process.stdin.resume().on('end',()=>process.stdout.write(Buffer.from([0,0,0,5,12,0,0,0,0])))";
  await expect(identities(new Pageant(runner(answer, seen), 'pagent.exe'))).resolves.toEqual({
    failed: false,
    count: 0,
  });
  // Four bytes of length and the one byte that asks for the keys.
  expect(seen).toMatchObject([{ command: 'pagent.exe', args: ['5'], env: { A: 'allowed' } }]);
});

it('says so when Pageant is not running', async () => {
  await expect(identities(new Pageant(runner('process.exit(11)')))).resolves.toEqual({
    failed: true,
    count: 0,
  });
});

it('asks no Pageant where nothing can start a program', async () => {
  await expect(identities(new UserAgent(['pageant']))).resolves.toEqual({
    failed: false,
    count: 0,
  });
});
