import { expect, it } from 'vitest';
import { createLog } from './log';
import { fakeClock } from './testing';

it('writes counts once a minute and nothing while nothing happens', () => {
  const clock = fakeClock(0);
  const lines: string[] = [];
  const log = createLog(clock, (line) => lines.push(line));
  log.fact('listening', { port: 443 });
  clock.pass(600_000);
  log.webhook(404);
  log.webhook(404);
  log.count('device.opened');
  clock.pass(59_999);
  expect(lines).toHaveLength(1);
  clock.pass(1);
  expect(lines.map((line) => JSON.parse(line) as unknown)).toEqual([
    { at: '1970-01-01T00:00:00.000Z', event: 'listening', port: 443 },
    { at: '1970-01-01T00:11:00.000Z', event: 'counts', 'webhook.404': 2, 'device.opened': 1 },
  ]);
  log.flush();
  expect(lines).toHaveLength(2);
  expect(clock.timers).toBe(0);
});
