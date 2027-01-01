import { connect } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { FakeClock } from '../kernel';
import { clockFromSocket, steeredClock } from './test-clock';

it('goes on with the clock below it, and a sleep runs what was due once and in order', () => {
  const base = new FakeClock(1_000);
  const clock = steeredClock(base);
  const ran: string[] = [];
  clock.setTimer(60_000, () => {
    ran.push('minute');
    clock.setTimer(60_000, () => ran.push('next minute'));
  });
  clock.setTimer(30_000, () => ran.push('half'));
  clock.setTimer(3_600_000, () => ran.push('hour'));
  const cancel = clock.setTimer(10_000, () => ran.push('never'));
  cancel();
  base.advance(30_000);
  expect(ran).toEqual(['half']);

  clock.sleep(600_000);
  expect(clock.now()).toBe(1_000 + 630_000);
  expect(ran).toEqual(['half', 'minute']);
  base.advance(60_000);
  expect(ran).toEqual(['half', 'minute', 'next minute']);
  // The hour has 690 s less to go.
  base.advance(3_600_000 - 690_000 - 1);
  expect(ran).toHaveLength(3);
  base.advance(1);
  expect(ran.at(-1)).toBe('hour');
});

it.skipIf(process.platform === 'win32')('takes the time to sleep from a socket', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'koda-clock-'));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  const { clock, server } = clockFromSocket(join(folder, 'clock.sock'));
  onTestFinished(() => void server.close());
  const before = clock.now();
  const socket = connect(join(folder, 'clock.sock'));
  onTestFinished(() => void socket.destroy());
  socket.write('86400000\n');
  const answer = await new Promise<string>((resolve) =>
    socket.once('data', (data) => resolve(data.toString())),
  );
  expect(Number(answer)).toBeGreaterThanOrEqual(before + 86_400_000);
  expect(clock.now()).toBeGreaterThanOrEqual(before + 86_400_000);
  const ended = new Promise((resolve) => socket.once('close', resolve));
  socket.write('later\n');
  await ended;
});
