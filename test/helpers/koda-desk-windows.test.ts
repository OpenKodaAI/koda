import type { ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { release, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDeskHost } from '../../src/core/computer/desk/host';
import type { DeskPipe } from '../../src/core/computer/desk/pipe';
import { realClock } from '../../src/core/kernel';
import { ended, pathFor, program, run, start, startFile, windows } from './program';

/**
 * `koda-desk.exe` at a real screen of Windows, or in Wine at an X server (L23 §5.11). A small
 * window of the tests writes down what arrives at it.
 */

const wine = process.env.KODA_HELPERS_RUNNER !== undefined;
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const seen = <T>(read: () => T, timeout = 8_000) => expect.poll(read, { timeout, interval: 30 });
const session = async () =>
  JSON.parse((await run('koda-desk', ['session'], '')).out) as { session: string; user: string };
const there = windows && (await session()).session === 'active';
if (process.env.KODA_REQUIRE_DESKTOP === '1' && !there) throw new Error('nobody is logged in here');

/** From 2004 on a picture leaves the sign out. */
const hidden = !wine && Number(release().split('.')[2]) >= 19_041;
const LEFT = 40;
const TOP = 80;

describe.skipIf(!windows)('koda-desk.exe', { timeout: 60_000 }, () => {
  it('checks itself', async () => {
    const { code, out } = await run('koda-desk', ['selftest'], '');
    expect({ code, ...(JSON.parse(out) as object) }).toEqual({
      ...{ code: 0, helper: 'koda-desk', protocol: 1 },
    });
  });

  it('L23 §5.11: says whether a person is at the screen, and for which user', async () => {
    const { session: is, user } = await session();
    expect(is).toBeOneOf(['active', 'locked', 'none']);
    expect(user).toMatch(/^S-1-5-21-[\d-]+$/);
  });

  it('refuses other words', async () => {
    const code = async (...args: string[]) => (await run('koda-desk', args, '')).code;
    expect(await code()).toBe(64);
    expect(await code('listen', 'a', 'b')).toBe(64);
    // No name of a pipe.
    expect(await code('bridge', '..\\x')).toBe(73);
    expect(await code('join', 'a b')).toBe(73);
  });
});

describe.skipIf(!there)('koda-desk.exe at a screen', { timeout: 60_000 }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'koda-desk-'));
  const witness = join(program('koda-desk'), '..', 'test', 'desk-witness.exe');
  const children = new Set<ChildProcess>();
  const hosts = new Set<ReturnType<typeof createDeskHost>>();

  function kept<T extends ChildProcess>(one: T): T {
    children.add(one);
    one.once('exit', () => children.delete(one));
    return one;
  }
  function pipe(args = ['stdio'], file?: string): DeskPipe & { child: ReturnType<typeof start> } {
    const one = kept(file ? startFile(file, args) : start('koda-desk', args));
    one.stderr.resume();
    return { stdin: one.stdin, stdout: one.stdout, close: () => one.stdin.end(), child: one };
  }
  function desk(open: () => DeskPipe = () => pipe()) {
    const host = createDeskHost({
      clock: realClock,
      open: () => Promise.resolve(open()),
      locale: () => 'pt-BR',
    });
    hosts.add(host);
    return host;
  }
  async function driven(open?: () => DeskPipe) {
    const host = desk(open);
    const { displays } = await host.call('computer.displays', {});
    const display = displays.find(({ primary }) => primary)!;
    return { host, display, driver: await host.driver('koda-desk', display) };
  }
  /** What the window of the tests heard, one line for each. */
  async function window() {
    const file = join(dir, `${randomBytes(4).toString('hex')}.txt`);
    const place = [LEFT, TOP, 400, 300].map(String);
    const child = kept(startFile(witness, ['window', pathFor(file), ...place]));
    const read = () => (existsSync(file) ? readFileSync(file, 'utf8') : '');
    const arrives = (words: string) =>
      vi.waitFor(() => expect(read()).toContain(words), { timeout: 15_000, interval: 50 });
    await arrives('ready');
    // A click gives it the keyboard.
    const { host, driver } = await driven();
    await driver.click({ x: LEFT + 5, y: TOP + 5 }, 'left', 1);
    await arrives('left-up 5 5').catch(async (error: unknown) => {
      const point = [LEFT + 5, TOP + 5].map(String);
      const { out } = await ended(kept(startFile(witness, ['at', ...point])));
      throw new Error(`the click did not arrive\n${out}`, { cause: error });
    });
    host.close();
    const before = read().length;
    const lines = () => read().slice(before).split('\n').filter(Boolean);
    const text = () =>
      String.fromCharCode(
        ...lines()
          .filter((line) => line.startsWith('char '))
          .map((line) => Number(line.split(' ')[1])),
      );
    /** Whether what is typed comes here. A window can get a click without that. */
    const hears = () =>
      read()
        .split('\n')
        .findLast((line) => /^(?:focus|blur) /.test(line))
        ?.startsWith('focus') === true;
    return { lines, text, hears, close: () => child.kill() };
  }
  const picture = async ({ host, display }: Awaited<ReturnType<typeof driven>>) =>
    host.call('computer.capture', {
      ...{ displayId: display.id, size: { widthPx: display.widthPx, heightPx: display.heightPx } },
    });
  const color = (shot: { bitmap: Uint8Array; widthPx: number }, x: number, y: number) =>
    [...shot.bitmap.subarray((y * shot.widthPx + x) * 4, (y * shot.widthPx + x) * 4 + 3)].reverse();
  const show = ({ host, display }: Awaited<ReturnType<typeof driven>>, agentName: string) =>
    host.call('computer.indicator.show', {
      sessionId: 'cus_00000000000000000000000000' as never,
      ...{ displayId: display.id, agentName, actionKey: null },
    });

  let one: Awaited<ReturnType<typeof window>>;
  /**
   * Gives the window the keyboard. Something else of Windows can lie over it for a moment, and then a
   * click goes there and what is typed after it too.
   */
  const focus = (driver: Awaited<ReturnType<typeof driven>>['driver']) =>
    vi.waitFor(
      async () => {
        const from = one.lines().length;
        await driver.click({ x: LEFT + 9, y: TOP + 9 }, 'left', 1);
        await wait(200);
        expect(one.lines().slice(from)).toContain('left-up 9 9');
        expect(one.hears()).toBe(true);
      },
      { timeout: 15_000, interval: 250 },
    );
  beforeAll(async () => {
    one = await window();
  });
  afterEach(() => {
    for (const host of hosts) host.close();
    hosts.clear();
  });
  afterAll(async () => {
    for (const child of children) child.kill('SIGKILL');
    await wait(200);
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });

  it('names the screens and gives a picture of one, pixel for pixel', async () => {
    const made = await driven();
    expect(made.display).toMatchObject({ x: 0, y: 0, scale: 1 });
    expect(made.display.id).toMatch(/^[A-Za-z0-9]+$/);
    // Something else of Windows can lie over the window for a moment.
    await vi.waitFor(
      async () => {
        const shot = await picture(made);
        expect(shot.bitmap).toHaveLength(made.display.widthPx * made.display.heightPx * 4);
        expect(color(shot, LEFT, TOP)).toEqual([255, 255, 255]);
        expect(color(shot, LEFT + 399, TOP + 299)).toEqual([255, 255, 255]);
      },
      { timeout: 15_000, interval: 250 },
    );
    await expect(made.host.call('computer.selfTest', { kind: 'input' })).resolves.toEqual({
      ok: true,
    });
    await expect(
      made.host.call('computer.capture', { displayId: 'none', size: { widthPx: 1, heightPx: 1 } }),
    ).rejects.toMatchObject({ code: 'computer.driver_failed' });
  });

  it('types every character as it is, and presses the keys of a chord', async () => {
    const { driver } = await driven();
    const from = one.text().length;
    const text = 'Olá, World! "Ação" 100% #ok ~ €uro 你好 ёж 🙂\tend';
    await driver.type(text, 0);
    await seen(() => one.text().slice(from)).toBe(text);
    await driver.key(['enter']);
    await driver.key(['control', 'a']);
    await driver.key(['shift', 'a']);
    await seen(() => one.text().slice(from)).toBe(text + '\r\u0001A');
    await driver.key(['left']);
    // The arrow, and not the 4 of the number pad.
    await seen(() => one.lines().at(-1)).toBe(`key ${0x25} ${0x14b}`);
    await expect(driver.key(['hyper', 'a'])).rejects.toMatchObject({
      code: 'computer.unsupported',
    });
  });

  it('clicks, drags and scrolls where it was told', async () => {
    const { driver } = await driven();
    const heard = async (act: () => Promise<unknown>, count: number) => {
      const from = one.lines().length;
      await act();
      await seen(() => one.lines().length - from).toBeGreaterThanOrEqual(count);
      return one.lines().slice(from);
    };
    const at = { x: LEFT + 63, y: TOP + 32 };
    expect(await heard(() => driver.click(at, 'left', 2), 4)).toEqual([
      ...['left 63 32', 'left-up 63 32', 'twice 63 32', 'left-up 63 32'],
    ]);
    expect(await heard(() => driver.click(at, 'right', 1), 2)).toEqual([
      ...['right 63 32', 'right-up 63 32'],
    ]);
    expect(await heard(() => driver.scroll(at, 0, 240), 2)).toEqual([
      'wheel -120 0',
      'wheel -120 0',
    ]);
    expect(await heard(() => driver.scroll(at, 0, -120), 1)).toEqual(['wheel 120 0']);
    expect(await heard(() => driver.scroll(at, 120, 0), 1)).toEqual(['across 120 0']);
    const to = { x: LEFT + 123, y: TOP + 84 };
    expect(await heard(() => driver.drag(at, to), 2)).toEqual(['left 63 32', 'left-up 123 84']);
    expect(await driver.cursor()).toEqual(to);
  });

  it('L23 §5.11: shows a sign that no picture has, and that a click goes through', async () => {
    const made = await driven();
    const strip = async () => {
      const shot = await picture(made);
      return Buffer.from(shot.bitmap.subarray(0, shot.widthPx * 24 * 4)).toString('base64');
    };
    const none = await strip();
    await show(made, 'Zoë');
    await wait(200);
    const signed = await strip();
    if (hidden) expect(signed).toBe(none);
    else expect(signed).not.toBe(none);
    await made.host.call('computer.indicator.update', {
      sessionId: 'cus_00000000000000000000000000' as never,
      ...{ agentName: 'Zoë', actionKey: 'computer.desktop.action.pointer' },
    });
    // The words are left of the middle, and the Stop is not.
    await made.driver.click({ x: Math.round(made.display.widthPx / 2) - 60, y: 8 }, 'left', 1);
  });

  it('L23 §5.11: a stop on the sign ends what runs, and Koda never presses it', async () => {
    const made = await driven();
    let stops = 0;
    made.host.onStopped(() => (stops += 1));
    await show(made, 'Ação 你');
    const { driver, display } = made;
    // Where the driver refuses to click is the Stop.
    let stop: { x: number; y: number } | undefined;
    for (let x = Math.round(display.widthPx / 2); !stop && x < display.widthPx; x += 12) {
      const code = await driver.click({ x, y: 10 }, 'left', 1).then(
        () => undefined,
        (error: { code: string }) => error.code,
      );
      if (code === 'computer.self_target') stop = { x: x + 12, y: 10 };
      else expect(code).toBeUndefined();
    }
    expect(stop).toBeDefined();
    await focus(driver);
    const from = one.text().length;
    const typing = driver.type('x'.repeat(100), 50);
    typing.catch(() => undefined);
    await seen(() => one.text().slice(from)).toContain('xx');
    const person = await driven();
    await person.driver.click(stop!, 'left', 1);
    await expect(typing).rejects.toMatchObject({ code: 'computer.driver_failed' });
    expect(stops).toBe(1);
    await expect(driver.type('y', 0)).rejects.toMatchObject({ code: 'computer.driver_failed' });
    await wait(200);
    expect(one.text().slice(from)).toMatch(/^x{2,99}$/);
    await made.host.driver('koda-desk', display);
    await focus(driver);
    await driver.type('z', 0);
    await seen(() => one.text().slice(from)).toContain('z');
  });

  it('a release ends what runs, and lets go of what holds', async () => {
    const { driver } = await driven();
    await focus(driver);
    const from = one.text().length;
    await driver.down({ x: LEFT + 20, y: TOP + 20 }, 'left');
    await seen(() => one.lines().at(-1)).toBe('left 20 20');
    const answers = Promise.allSettled([driver.type('a'.repeat(100), 50), driver.type('b', 0)]);
    await seen(() => one.text().slice(from)).toContain('aa');
    await driver.releaseAll();
    expect((await answers).map(({ status }) => status)).toEqual(['rejected', 'rejected']);
    await seen(() => one.lines().at(-1)).toBe('left-up 20 20');
    await driver.type('c', 0);
    await seen(() => one.text().slice(from)).toMatch(/^a+c$/);
  });

  it('sees what somebody else does, and not what it did itself', async () => {
    const { host, driver } = await driven();
    const person = await driven();
    await driver.move({ x: 300, y: 300 });
    await wait(300);
    const own = await host.activity();
    expect(own.lastInjectedAt).toBeGreaterThan(realClock.monotonic() - 2_000);
    const known = own.personAt ?? 0;
    await wait(300);
    const at = realClock.monotonic();
    await person.driver.move({ x: 500, y: 300 });
    await wait(150);
    const after = await host.activity();
    expect(after.cursor).toEqual({ x: 500, y: 300 });
    expect(after.personAt).toBeGreaterThan(known);
    expect(Math.abs((after.personAt ?? 0) - at)).toBeLessThan(200);
  });

  it('lets go of every key when its peer goes', async () => {
    const gone = pipe();
    const { driver } = await driven(() => gone);
    await driver.down({ x: LEFT + 30, y: TOP + 30 }, 'left');
    await seen(() => one.lines().at(-1)).toBe('left 30 30');
    const over = ended(gone.child);
    gone.stdin.end();
    expect((await over).code).toBe(0);
    await seen(() => one.lines().at(-1)).toBe('left-up 30 30');
  });

  describe('through the bridge', () => {
    const name = () => 'desk-' + randomBytes(16).toString('hex');

    it('L23 AC 32: serves over a pipe of this user, to its own other half alone', async () => {
      const pipeName = name();
      const bridge = pipe(['bridge', pipeName]);
      await wait(500);
      // Nobody else can have the name. Wine does not look whether it is the first one.
      if (!wine) expect((await run('koda-desk', ['bridge', pipeName], '')).code).toBe(73);
      const other = await ended(
        kept(startFile(witness, ['rights', `\\\\.\\pipe\\koda-${pipeName}`])),
      );
      const { user: sid } = await session();
      // The text of a right names the first administrator of a computer with two letters.
      const user = sid.endsWith('-500') ? 'LA' : sid;
      const [rights = '', heard] = other.out.split('\n');
      expect(heard).toBe('nothing');
      expect(rights).toContain(`O:${user}`);
      expect(
        rights
          .match(/\(A;[^)]*\)/g)
          ?.map((rule) => rule.split(';').at(-1))
          ?.sort(),
      ).toEqual([`${user})`, 'SY)'].sort());
      // The real one is served after that, and everything goes with the peer.
      const half = ended(kept(start('koda-desk', ['join', pipeName])));
      const { driver, display } = await driven(() => bridge);
      expect(display.primary).toBe(true);
      await driver.down({ x: LEFT + 40, y: TOP + 40 }, 'left');
      await seen(() => one.lines().at(-1)).toBe('left 40 40');
      const over = ended(bridge.child);
      bridge.stdin.end();
      expect((await over).code).toBe(0);
      expect((await half).code).toBe(0);
      await seen(() => one.lines().at(-1)).toBe('left-up 40 40');
    });

    it('does not serve a pipe that another program made', async () => {
      const file = join(dir, 'other.exe');
      copyFileSync(program('koda-desk'), file);
      const pipeName = name();
      const bridge = pipe(['bridge', pipeName], file);
      await wait(500);
      expect((await run('koda-desk', ['join', pipeName], '')).code).toBe(73);
      bridge.child.kill('SIGKILL');
    });
  });

  it.skipIf(wine)(
    'L23 §5.11: never gives a picture while another desktop covers the one of the person',
    async () => {
      const made = await driven();
      let changes = 0;
      made.host.onDisplaysChanged(() => (changes += 1));
      const away = ended(kept(startFile(witness, ['away', '3000'])));
      await seen(() => changes).toBe(1);
      await expect(picture(made)).rejects.toMatchObject({ code: 'computer.driver_failed' });
      await expect(made.driver.type('x', 0)).rejects.toMatchObject({
        code: 'computer.driver_failed',
      });
      const { out } = await run('koda-desk', ['stdio'], '');
      expect(out).toBe('{"event":"no-person","protocol":1}\n');
      expect((await away).code).toBe(0);
      await seen(() => changes).toBe(2);
      await expect(picture(made)).resolves.toBeDefined();
    },
  );

  it.skipIf(wine)('L23 §5.4: refuses a window with more rights, and says so', async () => {
    // Nobody can have more rights than a program that was marked down.
    const file = join(dir, basename(program('koda-desk')));
    copyFileSync(program('koda-desk'), file);
    const { spawnSync } = await import('node:child_process');
    const marked = spawnSync('icacls.exe', [file, '/setintegritylevel', 'Low'], {
      windowsHide: true,
    });
    expect(marked.status).toBe(0);
    const { driver } = await driven(() => pipe(['stdio'], file));
    await expect(driver.click({ x: LEFT + 9, y: TOP + 9 }, 'left', 1)).rejects.toMatchObject({
      code: 'computer.target_elevated',
    });
    await expect(driver.type('x', 0)).rejects.toMatchObject({ code: 'computer.target_elevated' });
  });
});
