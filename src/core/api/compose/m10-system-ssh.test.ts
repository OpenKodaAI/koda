import { expect, it } from 'vitest';
import { localClient } from '../../../../test/fixtures/local-client';
import { realClock } from '../../kernel';
import type { PtyBridge } from '../../terminals';
import { systemSsh } from './m10-system-ssh';
import type { Kernel } from './types';

type Asked = Parameters<PtyBridge['spawn']>[0];
const kernel = { clock: realClock, ports: {} } as unknown as Kernel;

it('a Windows desktop offers no connection through its own ssh', () => {
  expect(systemSsh(kernel, 'win32', () => ({}))).toEqual({});
});

it.skipIf(process.platform === 'win32')('gives ssh a terminal with a size and text', async () => {
  const env = { PATH: process.env['PATH'] ?? '/usr/bin:/bin' };
  const { terminal: open } = localClient(env, '/').client;
  // The process of the terminals needs a build. What it is asked is the same.
  const pty = {
    close: () => undefined,
    async spawn({ command, args, env: own, cwd, owner, pty: size }: Asked) {
      expect(owner).toBe('terminal');
      const { cols = 0, rows = 0 } = size ?? {};
      const child = await open({ command, args, env: own, cwd, cols, rows });
      return {
        ...child,
        write: (data: Uint8Array) => {
          // It passes text on, as the real one does.
          child.write(Buffer.from(Buffer.from(data).toString()));
        },
      };
    },
  } as unknown as PtyBridge;
  const { system } = systemSsh(
    { ...kernel, ports: { pty } } as unknown as Kernel,
    'linux',
    () => env,
  );
  const terminal = await system?.terminal({
    command: '/bin/sh',
    args: ['-c', 'stty -echo; stty size; read word; echo "$TERM $word"; exit 3'],
    ...{ env: { ...env, TERM: 'vt100' }, cwd: '/', cols: 91, rows: 33 },
  });
  let seen = '';
  const read = (async () => {
    for await (const chunk of terminal?.output ?? []) seen += Buffer.from(chunk).toString();
  })();
  await expect.poll(() => seen).toContain('33 91');
  const word = Buffer.from('olá\n');
  terminal?.write(word.subarray(0, 3));
  terminal?.write(word.subarray(3));
  await read;
  expect(seen).toContain('vt100 olá');
  expect(await terminal?.exited).toMatchObject({ exitCode: 3 });
});
