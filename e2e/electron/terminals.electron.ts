import { stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, type ElectronApplication, type Page } from '@playwright/test';
import type { KodaClient, KodaInputs, KodaOutputs } from '@koda/contracts/rpc';
import { test } from './desktop';
import { mainWindow, rpc, supervisor } from './launch';

interface TerminalWindow {
  kodaTerminalTest: Pick<KodaClient['code'], 'attachTerminal'>;
}

const portDeadline = 4_000;
const overwrites = 17 * 1024;

// Each 64-byte overwrite reuses one row. Exceed replay capacity without a large screen.
const peer = String.raw`#!/usr/bin/env node
const { stdin, stdout, env } = process;
if (process.argv[2] !== '-l' || process.cwd() !== env.HOME || env.KODA_PARENT_CANARY ||
    !stdin.isTTY || !stdout.isTTY || stdout.columns !== 80 || stdout.rows !== 24) process.exit(2);
require('node:fs').appendFileSync('terminal-starts', '+');
const server = require('node:net').createServer(socket => socket.destroy());
const reply = n => 'reply-' + n + '-' + process.pid + '-http://localhost:' + server.address().port + '!';
let phase = 0;
stdin.setEncoding('utf8').on('data', input => {
  if (phase === 0 && input === 'alpha\n') {
    phase++;
    server.listen(0, '127.0.0.1', () => stdout.write(reply(1)));
  } else if (phase === 1 && input === 'beta\n' && server.listening) {
    phase++;
    stdout.write(('X'.repeat(63) + '\r').repeat(${overwrites}) + '\x1b[2J\x1b[H' + reply(2));
  } else process.exit(3);
});
`;

async function checkReader(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(() =>
        Object.keys((globalThis as unknown as TerminalWindow).kodaTerminalTest ?? {}),
      ),
    )
    .toEqual(['attachTerminal']);
}

function attach(page: Page, input: KodaInputs['code']['attachTerminal']) {
  return page.evaluateHandle(async (request) => {
    const { kodaTerminalTest } = globalThis as unknown as TerminalWindow;
    return kodaTerminalTest.attachTerminal(request);
  }, input);
}

type Reader = Awaited<ReturnType<typeof attach>>;

async function snapshot(reader: Reader, screen: string) {
  const view = await reader.evaluate(async (stream, expected) => {
    const next = await stream.next();
    if (next.done || next.value.type !== 'snapshot') throw new Error('Missing PTY snapshot');
    const { cursor, value } = next.value;
    return { cursor, exact: value.data === expected && value.seq === cursor };
  }, screen);
  expect(view.exact).toBe(true);
  return view.cursor;
}

// Keep terminal text in the disposable document, even on a failed assertion.
function reply(reader: Reader, after: number) {
  return reader.evaluate(async (stream, seq) => {
    let tail = '',
      count = 0,
      size = 0;
    for (let frame = 0; frame < 128; frame++) {
      const next = await stream.next();
      if (next.done || next.value.type !== 'items') throw new Error('Expected live PTY output');
      for (const item of next.value.items) {
        if (item.kind !== 'output' || item.seq !== ++seq) throw new Error('PTY sequence gap');
        size += item.data.length;
        if (size > 2 * 1024 * 1024) throw new Error('Unexpected PTY volume');
        count += item.data.length - item.data.replaceAll('X', '').length;
        tail = (tail + item.data).slice(-128);
      }
      if (seq !== next.value.cursor) throw new Error('Incorrect PTY cursor');
      const match = /reply-([12])-(\d+)-http:\/\/localhost:(\d+)!$/.exec(tail);
      if (match)
        return {
          seq,
          count,
          phase: Number(match[1]),
          pid: Number(match[2]),
          port: Number(match[3]),
        };
    }
    throw new Error('Missing fixture reply');
  }, after);
}

async function status(app: ElectronApplication) {
  const { terminals, ports } = await rpc<KodaOutputs['status']['snapshot']>(app, 'status.snapshot');
  return { terminals, ports: ports?.map(({ port, pid, hostId }) => ({ port, pid, hostId })) };
}

test('L20 AC 17, L20 AC 18: reload a live desktop PTY, replay its screen and remove its listener on close', async ({
  desktop,
}) => {
  test.skip(process.platform === 'win32', 'The disposable login executable uses POSIX SHELL.');
  await writeFile(desktop.terminalFixture, peer, { mode: 0o700, flag: 'wx' });
  const app = await desktop.launch({ terminalFixture: true });
  const page = await mainWindow(app);
  await rpc(app, 'vault.setup', { method: 'passphrase', passphrase: desktop.passphrase });
  await checkReader(page);
  const core = await supervisor(app);
  expect(await status(app)).toEqual({ terminals: 0, ports: [] });
  const { value } = await rpc<KodaOutputs['code']['createTerminal']>(app, 'code.createTerminal', {
    cwd: desktop.homeDir,
    cols: 80,
    rows: 24,
  });
  const { id } = value;
  let closing: number;
  try {
    expect(value).toMatchObject({ shell: desktop.terminalFixture, kind: 'user', state: 'running' });
    const first = await attach(page, { id });
    const initial = await snapshot(first, '');
    const opening = performance.now();
    await rpc(app, 'code.writeTerminal', { id, data: 'alpha\r' });
    const live = await reply(first, initial);
    expect(live).toMatchObject({ phase: 1, count: 0 });
    const { pid, port } = live;
    const active = { terminals: 1, ports: [{ pid, port, hostId: null }] };
    await expect.poll(() => status(app), { timeout: portDeadline }).toEqual(active);
    expect(performance.now() - opening).toBeLessThanOrEqual(portDeadline);

    await page.reload();
    await checkReader(page);
    expect(await supervisor(app)).toEqual(core);
    expect(await rpc(app, 'code.listTerminals')).toEqual([value]);
    const resumed = await attach(page, { id, after: initial });
    expect(await reply(resumed, initial)).toEqual(live);
    await rpc(app, 'code.writeTerminal', { id, data: 'beta\r' });
    const next = await reply(resumed, live.seq);
    expect(next).toMatchObject({ phase: 2, count: 63 * overwrites, pid, port });
    const stale = await attach(page, { id, after: initial });
    expect(await snapshot(stale, `reply-2-${pid}-http://localhost:${port}!`)).toBe(next.seq);
    expect(await status(app)).toEqual(active);
  } finally {
    closing = performance.now();
    await rpc(app, 'code.closeTerminal', { id });
  }

  await expect
    .poll(() => status(app), { timeout: portDeadline })
    .toEqual({ terminals: 0, ports: [] });
  expect(performance.now() - closing).toBeLessThanOrEqual(portDeadline);
  expect(await rpc(app, 'code.listTerminals')).toEqual([]);
  await expect(rpc(app, 'code.writeTerminal', { id, data: 'late\r' })).rejects.toThrow(
    'rpc.not_found',
  );
  expect((await stat(join(desktop.homeDir, 'terminal-starts'))).size).toBe(1);
});
