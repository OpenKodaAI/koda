import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { createLogger, FakeClock, memorySink } from '../../kernel';
import { createProcInfo } from '../../processes';
import { listenForDesktop, type LinkListener } from './listener';

/** Where the desktop finds the Core of its host (L24b §2.6, §5.14). */

let folder: string;
let accepted: WebSocket[];
const open: { terminate(): void }[] = [];
const listeners: LinkListener[] = [];
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'koda-run-'));
  accepted = [];
});
afterEach(() => {
  for (const ws of open.splice(0)) ws.terminate();
  for (const listener of listeners.splice(0)) listener.close();
  rmSync(folder, { recursive: true, force: true });
});

const run = (...path: string[]) => join(folder, 'run', ...path);
async function listen(loopback = false, socket = run('core.sock')): Promise<LinkListener> {
  const listener = await listenForDesktop(
    { socket, loopback, detach: false },
    {
      accept: (ws) => Promise.resolve(void accepted.push(ws)),
      logger: createLogger({ clock: new FakeClock(), sinks: [memorySink()], level: 'debug' }),
    },
  );
  listeners.push(listener);
  return listener;
}
const dial = (url: string) =>
  new Promise<WebSocket>((resolve, reject) => {
    const ws = new WebSocket(url);
    open.push(ws);
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
const me = `${process.pid} ${createProcInfo().startTime(process.pid) ?? 0}`;
const port = () => {
  const [number, ...rest] = readFileSync(run('core.port'), 'utf8').trim().split(' ');
  expect(rest.join(' ')).toBe(me);
  return Number(number);
};

describe.skipIf(process.platform === 'win32')('the socket of a host Core', () => {
  it('is ours alone, and says who listens', async () => {
    const listener = await listen();
    expect(statSync(run()).mode & 0o777).toBe(0o700);
    expect(statSync(run('core.sock')).mode & 0o777).toBe(0o600);
    expect(readFileSync(run('core.pid'), 'utf8')).toBe(`${me}\n`);
    expect(existsSync(run('core.port'))).toBe(false);
    await dial(`ws+unix://${run('core.sock')}:/`);
    await vi.waitFor(() => expect(accepted).toHaveLength(1));

    listener.close();
    for (const file of ['core.sock', 'core.pid', 'core.port'])
      expect(existsSync(run(file))).toBe(false);
  });

  it('takes the place of what a Core left that died', async () => {
    mkdirSync(run(), { mode: 0o755 });
    writeFileSync(run('core.sock'), '');
    writeFileSync(run('core.port'), '47815 99 99\n');
    writeFileSync(run('core.pid'), '99 99\n');
    await listen();
    expect(statSync(run()).mode & 0o777).toBe(0o700);
    expect(statSync(run('core.sock')).isSocket()).toBe(true);
    expect(existsSync(run('core.port'))).toBe(false);
    expect(readFileSync(run('core.pid'), 'utf8')).toBe(`${me}\n`);
  });

  it('never follows a link to a folder of somebody else', async () => {
    mkdirSync(join(folder, 'elsewhere'));
    symlinkSync(join(folder, 'elsewhere'), run());
    await expect(listen()).rejects.toMatchObject({ code: 'core.invalid_config' });
  });

  it('becomes a port when its name is too long for the system', async () => {
    const long = join(folder, 'n'.repeat(120), 'run/core.sock');
    const listener = await listen(false, long);
    const text = readFileSync(join(folder, 'n'.repeat(120), 'run/core.port'), 'utf8');
    await dial(`ws://127.0.0.1:${text.split(' ')[0] ?? ''}/`);
    await vi.waitFor(() => expect(accepted).toHaveLength(1));
    listener.close();
  });

  it('does not keep more than 32 that never prove themselves', async () => {
    await listen();
    const all = Array.from({ length: 32 }, () => dial(`ws+unix://${run('core.sock')}:/`));
    await Promise.all(all);
    const more = await dial(`ws+unix://${run('core.sock')}:/`);
    await new Promise((resolve) => more.once('close', resolve));
    expect(accepted).toHaveLength(32);
  });
});

it('L24b §5.14: the port is on the loopback, and its number stands in a file of ours', async () => {
  await listen(true);
  await dial(`ws://127.0.0.1:${port()}/`);
  await vi.waitFor(() => expect(accepted).toHaveLength(1));
  if (process.platform !== 'win32') expect(statSync(run('core.port')).mode & 0o777).toBe(0o600);
  expect(existsSync(run('core.sock'))).toBe(false);
});
