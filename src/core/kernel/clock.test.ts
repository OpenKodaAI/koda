import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { FakeClock, onTimerError, realClock, toIso } from './clock';

describe('FakeClock', () => {
  it('only moves when advanced and fires due timers in order', () => {
    const clock = new FakeClock(1_000);
    const fired: string[] = [];
    clock.setTimer(200, () => fired.push('b'));
    clock.setTimer(100, () => {
      fired.push('a');
      clock.setTimer(50, () => fired.push('a2'));
    });
    const cancel = clock.setTimer(150, () => fired.push('cancelled'));
    cancel();
    expect(clock.now()).toBe(1_000);
    clock.advance(99);
    expect(fired).toEqual([]);
    clock.advance(101);
    expect(fired).toEqual(['a', 'a2', 'b']);
    expect(clock.now()).toBe(1_200);
    expect(clock.pendingTimers()).toBe(0);
  });

  it('sleeps through periodic timers, which fire once when it wakes', () => {
    const clock = new FakeClock(0);
    const fired: number[] = [];
    const tick = () => {
      fired.push(clock.now());
      clock.setTimer(100, tick);
    };
    clock.setTimer(100, tick);
    clock.sleep(1_000);
    expect(fired).toEqual([1_000]);
    clock.advance(100);
    expect(fired).toEqual([1_000, 1_100]);
  });

  it('counts intervals and timers on, whatever the wall clock is set to (R5204)', () => {
    const clock = new FakeClock(1_000_000);
    const fired: number[] = [];
    clock.setTimer(100, () => fired.push(clock.now()));
    clock.advance(40);
    const from = clock.monotonic();
    clock.setWall(5_000);
    expect(clock.now()).toBe(5_000);
    expect(clock.nextDueIn()).toBe(60);
    clock.advance(59);
    expect(fired).toEqual([]);
    clock.advance(1);
    expect(fired).toEqual([5_060]);
    expect(clock.monotonic() - from).toBe(60);
  });

  it('realClock measures with whole milliseconds', async () => {
    const from = realClock.monotonic();
    await new Promise<void>((resolve) => realClock.setTimer(20, resolve));
    const passed = realClock.monotonic() - from;
    expect(Number.isInteger(passed)).toBe(true);
    expect(passed).toBeGreaterThanOrEqual(18);
  });

  it('formats ISO-8601', () => {
    expect(toIso(Date.UTC(2026, 11, 11, 10, 0, 0))).toBe('2026-12-11T10:00:00.000Z');
  });
});

describe('Clock.zone (M2 breakdown §6 Q20)', () => {
  it('FakeClock reports UTC by default and the zone it is given or moved to', () => {
    expect(new FakeClock().zone()).toBe('UTC');
    const clock = new FakeClock(0, 'America/Sao_Paulo');
    expect(clock.zone()).toBe('America/Sao_Paulo');
    clock.setZone('Asia/Tokyo');
    expect(clock.zone()).toBe('Asia/Tokyo');
  });

  it('realClock reports a zone Intl accepts', () => {
    const zone = realClock.zone();
    expect(() => new Intl.DateTimeFormat('en', { timeZone: zone })).not.toThrow();
  });
});

/** A mount namespace of its own: the machine that runs the test keeps its zone. */
const isolated = process.platform === 'linux' && spawnSync('unshare', ['-rm', 'true']).status === 0;

describe('the zone of the machine (L21 §5.6, R4673)', () => {
  it.skipIf(!isolated).each([
    [undefined, ['Europe/Berlin', 'Europe/Berlin', 'Asia/Tokyo', 'America/New_York']],
    ['Europe/Lisbon', ['Europe/Lisbon', 'Europe/Lisbon', 'Europe/Lisbon', 'Europe/Lisbon']],
  ])('is read again after a change on request, with TZ %s', (tz, zones) => {
    const etc = mkdtempSync(join(tmpdir(), 'koda-zone-'));
    const script = `
      const { rmSync, symlinkSync } = await import('node:fs');
      const { realClock } = await import(${JSON.stringify(new URL('./clock.ts', import.meta.url).href)});
      const move = (zone) => {
        rmSync('/etc/localtime', { force: true });
        symlinkSync('/usr/share/zoneinfo/' + zone, '/etc/localtime');
      };
      move('Europe/Berlin');
      const seen = [realClock.zone()];
      move('Asia/Tokyo');
      seen.push(realClock.zone());
      realClock.refreshZone();
      seen.push(realClock.zone());
      move('America/New_York');
      realClock.refreshZone();
      seen.push(realClock.zone());
      console.log(JSON.stringify([seen, process.env.TZ ?? null]));`;
    const { TZ: _, ...env } = process.env;
    const run = spawnSync(
      'unshare',
      ['-rm', 'sh', '-c', 'mount --bind "$0" /etc && exec "$@"', etc, process.execPath].concat([
        '--no-warnings',
        '--input-type=module',
        '-e',
        script,
      ]),
      { env: { ...env, ...(tz ? { TZ: tz } : {}) }, encoding: 'utf8' },
    );
    rmSync(etc, { recursive: true, force: true });
    expect(run.stderr).toBe('');
    expect(JSON.parse(run.stdout)).toEqual([zones, tz ?? null]);
  });
});

describe('a timer whose callback fails (R5767)', () => {
  it('the real clock reports a throw and a rejection, and the process goes on', async () => {
    const reported: unknown[] = [];
    onTimerError((error) => reported.push(error));
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    process.on('uncaughtException', unhandled);
    onTestFinished(() => {
      onTimerError(() => undefined);
      process.off('unhandledRejection', unhandled);
      process.off('uncaughtException', unhandled);
    });
    const thrown = new Error('thrown');
    const rejected = new Error('rejected');
    realClock.setTimer(0, () => {
      throw thrown;
    });
    // A function that takes `() => void` takes an async one too.
    realClock.setTimer(0, () => Promise.reject(rejected));
    await new Promise<void>((resolve) => realClock.setTimer(20, resolve));
    expect(reported).toEqual([thrown, rejected]);
    expect(unhandled).not.toHaveBeenCalled();
  });

  it('the clock of the tests lets a throw through, and keeps the other timers', () => {
    const clock = new FakeClock(0);
    const later = vi.fn();
    clock.setTimer(10, () => {
      throw new Error('not handled');
    });
    clock.setTimer(20, later);
    expect(() => clock.advance(30)).toThrow('not handled');
    expect([clock.now(), later.mock.calls.length]).toEqual([10, 0]);
    clock.advance(20);
    expect(later).toHaveBeenCalledTimes(1);
  });

  it('says only the code or the name on stderr while there is no logger', () => {
    const script = `
      import { realClock } from ${JSON.stringify(new URL('./clock.ts', import.meta.url).href)};
      const fail = (error) => () => { throw error; };
      realClock.setTimer(0, fail(Object.assign(new Error('a secret'), { code: 'db.busy' })));
      realClock.setTimer(1, fail(new TypeError('a secret')));
      realClock.setTimer(30, () => console.log('alive'));`;
    const { stdout, stderr, status } = spawnSync(
      process.execPath,
      ['--no-warnings', '--experimental-strip-types', '--input-type=module', '-e', script],
      { encoding: 'utf8' },
    );
    expect({ stdout, stderr, status }).toEqual({
      ...{ stdout: 'alive\n', status: 0 },
      stderr: 'timer callback failed: db.busy\ntimer callback failed: TypeError\n',
    });
  });
});
