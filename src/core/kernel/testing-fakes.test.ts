import { describe, expect, it } from 'vitest';
import { FakeClock } from './clock';
import { fakeAnchor, fakeSandbox, onceFree, settleOnClock } from './testing';

it('onceFree does it again while a file is held, and stops at any other error', () => {
  const answers = (...codes: string[]) => {
    let asked = 0;
    const act = () => {
      const code = codes[asked++];
      if (code) throw Object.assign(new Error(code), { code });
      return asked;
    };
    return { act, asked: () => asked };
  };
  expect(onceFree(answers('EBUSY', 'EPERM').act)).toBe(3);
  const gone = answers('ENOENT');
  expect(() => onceFree(gone.act)).toThrow('ENOENT');
  expect(gone.asked()).toBe(1);
});

describe('M3 kernel fakes', () => {
  it('FakeClock.nextDueIn reports the earliest pending timer', () => {
    const clock = new FakeClock(0);
    expect(clock.nextDueIn()).toBeUndefined();
    clock.setTimer(300, () => undefined);
    const cancel = clock.setTimer(50, () => undefined);
    expect(clock.nextDueIn()).toBe(50);
    cancel();
    expect(clock.nextDueIn()).toBe(300);
  });

  // Regression (M3 closing): the row-mac tests' helper spent its fake-time budget on event-loop turns
  // while scrypt ran on the libuv pool, then stopped advancing before the anchor armed its 50 ms
  // timer, and the test hung. Real work must not consume the budget.
  it('settleOnClock waits out real asynchronous work before the fake timer is armed', async () => {
    const clock = new FakeClock(0);
    const realWork = new Promise<void>((resolve) => setTimeout(resolve, 300));
    const value = await settleOnClock(
      clock,
      realWork.then(
        () => new Promise<string>((resolve) => clock.setTimer(50, () => resolve('ok'))),
      ),
    );
    expect(value).toBe('ok');
    expect(clock.now()).toBe(50);
  });

  it('settleOnClock does not advance into far timers while waiting on real work', async () => {
    const clock = new FakeClock(0);
    let fired = false;
    clock.setTimer(60_000, () => (fired = true));
    await settleOnClock(clock, new Promise<void>((resolve) => setTimeout(resolve, 50)));
    expect(fired).toBe(false);
    expect(clock.now()).toBe(0);
  });

  it('fakeSandbox records profiles and never confines', () => {
    const sandbox = fakeSandbox();
    expect(sandbox.wrap('ls', ['-la'], { writeRoots: ['/w'] })).toEqual({
      command: 'ls',
      args: ['-la'],
    });
    expect(sandbox.profiles).toHaveLength(1);
    expect(fakeSandbox('unavailable').wrap('ls', [], {})).toBeNull();
  });

  it('fakeAnchor stores the anchor, or answers unsupported off macOS', async () => {
    const anchor = fakeAnchor();
    expect(await anchor.write('h1')).toEqual({ ok: true });
    expect(await anchor.read()).toEqual({ anchor: 'h1' });
    expect(await fakeAnchor({ supported: false }).read()).toEqual({ unsupported: true });
  });

  it('fakeAnchor waits on the fake clock when slow', async () => {
    const clock = new FakeClock();
    const anchor = fakeAnchor({ delayMs: 50, clock });
    let done = false;
    const write = anchor.write('h').then(() => (done = true));
    await Promise.resolve();
    expect(done).toBe(false);
    clock.advance(50);
    await write;
    expect(anchor.value).toBe('h');
  });
});
