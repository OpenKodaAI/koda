import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createDeskHost } from '../../src/core/computer/desk/host';
import type { DeskPipe } from '../../src/core/computer/desk/pipe';
import { realClock } from '../../src/core/kernel';
import { ended, run, start } from './program';

/** `koda-desk` on a real X server without a screen (L23 §5.11). */

const XVFB = '/usr/bin/Xvfb';
const XTERM = '/usr/bin/xterm';
const ready = process.platform === 'linux' && existsSync(XVFB) && existsSync(XTERM);
if (process.env.KODA_REQUIRE_X11 === '1' && !ready) throw new Error('no Xvfb or xterm here');
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const seen = <T>(read: () => T, timeout = 8_000) => expect.poll(read, { timeout, interval: 30 });

describe.skipIf(!ready)('koda-desk', { timeout: 60_000 }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'koda-desk-'));
  const children = new Set<ChildProcess>();
  const hosts = new Set<ReturnType<typeof createDeskHost>>();
  let env: Record<string, string>;

  function child(command: string, args: string[], own: Record<string, string> = {}) {
    const one = spawn(command, args, { env: { PATH: '/usr/bin:/bin', HOME: dir, ...own } });
    children.add(one);
    one.once('exit', () => children.delete(one));
    return one;
  }
  /** The one of a session, with the sign-in that only its user has. */
  async function display() {
    const cookie = randomBytes(16);
    const auth = join(dir, 'Xauthority');
    const word = (text: string | Buffer) =>
      Buffer.concat([Buffer.from([text.length >> 8, text.length & 255]), Buffer.from(text)]);
    // Family `wild`, for every display.
    const entry = [Buffer.from([255, 255]), ...['', '', 'MIT-MAGIC-COOKIE-1', cookie].map(word)];
    writeFileSync(auth, Buffer.concat(entry), { mode: 0o600 });
    const server = spawn(
      XVFB,
      ['-displayfd', '3', '-auth', auth, '-nolisten', 'tcp', '-screen', '0', '800x600x24'],
      { stdio: ['ignore', 'ignore', 'ignore', 'pipe'] },
    );
    children.add(server);
    const number = await new Promise<string>((done, fail) => {
      server.once('exit', () => fail(new Error('Xvfb ended')));
      server.stdio[3]?.once('data', (said: Buffer) => done(said.toString().trim()));
    });
    return { DISPLAY: `:${number}`, XAUTHORITY: auth, HOME: dir };
  }

  function pipe(args = ['stdio'], own = env): DeskPipe & { child: ChildProcess } {
    const one = start('koda-desk', args, own);
    children.add(one);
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
  /** Writes what its window gets into a file: keys as they are, the mouse as numbers. */
  async function terminal(place: string, mouse = false) {
    const file = join(dir, `${randomBytes(4).toString('hex')}.txt`);
    const on = mouse ? `printf '\\033[?1002h\\033[?1006h';` : '';
    const script = `stty raw -echo; ${on} : > ${file}; exec cat > ${file}`;
    child(
      XTERM,
      ['-u8', '-bw', '0', '-geometry', place, '-fn', 'fixed', '-e', '/bin/sh', '-c', script],
      { ...env, LC_ALL: 'C.UTF-8' },
    );
    await seen(() => existsSync(file)).toBe(true);
    await wait(150);
    return () => readFileSync(file, 'utf8');
  }
  const picture = async (host: ReturnType<typeof desk>) => {
    const { displays } = await host.call('computer.displays', {});
    const { id, widthPx, heightPx } = displays[0]!;
    return host.call('computer.capture', { displayId: id, size: { widthPx, heightPx } });
  };
  const show = async (host: ReturnType<typeof desk>, agentName = 'Ada') => {
    const { displays } = await host.call('computer.displays', {});
    const at = { sessionId: 'cus_00000000000000000000000000' as never, displayId: displays[0]!.id };
    await host.call('computer.indicator.show', { ...at, agentName, actionKey: null });
  };
  const color = (shot: { bitmap: Uint8Array; widthPx: number }, x: number, y: number) =>
    [...shot.bitmap.subarray((y * shot.widthPx + x) * 4, (y * shot.widthPx + x) * 4 + 3)].reverse();
  /** The middle of the red button of the sign. */
  const stopOf = (shot: { bitmap: Uint8Array; widthPx: number }) => {
    const row = Array.from({ length: shot.widthPx }, (_, x) => x).filter(
      (x) => String(color(shot, x, 2)) === '198,40,40',
    );
    return { x: Math.round((row[0]! + row.at(-1)!) / 2), y: 8 };
  };

  beforeAll(async () => {
    env = await display();
  });
  afterEach(() => {
    for (const host of hosts) host.close();
    hosts.clear();
  });
  afterAll(() => {
    for (const one of children) one.kill('SIGKILL');
    rmSync(dir, { recursive: true, force: true });
  });

  it('checks itself', async () => {
    const { code, out } = await run('koda-desk', ['selftest'], '');
    expect({ code, ...(JSON.parse(out) as object) }).toEqual({
      ...{ code: 0, helper: 'koda-desk', protocol: 1 },
    });
  });

  it('names the screens and gives a picture of one, pixel for pixel', async () => {
    const host = desk();
    const { displays } = await host.call('computer.displays', {});
    expect(displays).toEqual([
      expect.objectContaining({ primary: true, x: 0, y: 0, widthPx: 800, heightPx: 600, scale: 1 }),
    ]);
    await terminal('40x10+0+0');
    const shot = await picture(host);
    expect(shot.bitmap).toHaveLength(800 * 600 * 4);
    expect(color(shot, 100, 60)).toEqual([255, 255, 255]);
    expect(color(shot, 700, 500)).toEqual([0, 0, 0]);
    await expect(host.call('computer.selfTest', { kind: 'input' })).resolves.toEqual({ ok: true });
    await expect(
      host.call('computer.capture', { displayId: 'none', size: { widthPx: 1, heightPx: 1 } }),
    ).rejects.toMatchObject({ code: 'computer.driver_failed' });
  });

  it('types what the layout has and what it does not have', async () => {
    const read = await terminal('80x20+0+0');
    const host = desk();
    const { displays } = await host.call('computer.displays', {});
    const driver = await host.driver('koda-desk', displays[0]!);
    await driver.move({ x: 100.4, y: 99.6 });
    const text = 'Olá, World! "Ação" 100% #ok ~ €uro 你好 ёж 🙂\tend';
    await driver.type(text, 0);
    await seen(read).toBe(text);
    await driver.key(['enter']);
    await driver.key(['control', 'a']);
    await driver.key(['shift', 'a']);
    await seen(read).toBe(text + '\r\u0001A');
    await expect(driver.key(['hyper', 'a'])).rejects.toMatchObject({
      code: 'computer.unsupported',
    });
  });

  it('clicks, drags and scrolls where it was told', async () => {
    const read = await terminal('80x20+0+0', true);
    const host = desk();
    const { displays } = await host.call('computer.displays', {});
    const driver = await host.driver('koda-desk', displays[0]!);
    // The font has cells of 6 by 13.
    await driver.click({ x: 63, y: 32 }, 'left', 2);
    const at = '11;3';
    await seen(read).toBe(`\u001b[<0;${at}M\u001b[<0;${at}m`.repeat(2));
    await driver.click({ x: 63, y: 32 }, 'right', 1);
    await seen(read).toContain(`\u001b[<2;${at}M\u001b[<2;${at}m`);
    await driver.scroll({ x: 63, y: 32 }, 0, 240);
    await seen(() => read().split('\u001b[<65;11;3M').length - 1).toBe(2);
    await driver.scroll({ x: 63, y: 32 }, 0, -120);
    await seen(() => read().split('\u001b[<64;11;3M').length - 1).toBe(1);
    await driver.drag({ x: 63, y: 32 }, { x: 123, y: 84 });
    await seen(read).toContain('\u001b[<0;21;7m');
    expect(await driver.cursor()).toEqual({ x: 123, y: 84 });
  });

  it('L23 §5.11: says on the sign who works and what it does', async () => {
    const host = desk();
    const signed = async () => {
      const shot = await picture(host);
      return Buffer.from(shot.bitmap.subarray(0, 800 * 24 * 4)).toString('base64');
    };
    const none = await signed();
    await show(host, 'Zoë');
    const who = await signed();
    expect(who).not.toBe(none);
    const at = { sessionId: 'cus_00000000000000000000000000' as never, agentName: 'Zoë' };
    const update = (actionKey: string | null) =>
      host.call('computer.indicator.update', { ...at, actionKey });
    await update('computer.desktop.action.pointer');
    const pointer = await signed();
    await update('computer.desktop.action.keyboard');
    const keyboard = await signed();
    expect(new Set([who, pointer, keyboard]).size).toBe(3);
    await update(null);
    expect(await signed()).toBe(who);
  });

  it('L23 §5.11: a stop on the sign ends what runs, and nothing goes in until it opens again', async () => {
    const read = await terminal('80x20+0+100');
    const host = desk();
    let stops = 0;
    host.onStopped(() => (stops += 1));
    await show(host, 'Ação 你');
    const { displays } = await host.call('computer.displays', {});
    const driver = await host.driver('koda-desk', displays[0]!);
    const stop = stopOf(await picture(host));
    // Koda never presses its own Stop. The rest of the sign lets a click through.
    await expect(driver.click(stop, 'left', 1)).rejects.toMatchObject({
      code: 'computer.self_target',
    });
    await driver.move({ x: 100, y: 200 });
    const typing = driver.type('x'.repeat(100), 50);
    typing.catch(() => undefined);
    await seen(read).toContain('xx');
    // The person, with a program of their own.
    const person = desk();
    const mouse = await person.driver('koda-desk', displays[0]!);
    await mouse.click(stop, 'left', 1);
    await expect(typing).rejects.toMatchObject({ code: 'computer.driver_failed' });
    expect(stops).toBe(1);
    const before = read().length;
    expect(before).toBeLessThan(100);
    await expect(driver.type('y', 0)).rejects.toMatchObject({ code: 'computer.driver_failed' });
    await wait(200);
    expect(read()).not.toContain('y');
    await host.driver('koda-desk', displays[0]!);
    await driver.move({ x: 100, y: 200 });
    await driver.type('z', 0);
    await seen(read).toContain('z');
  });

  it('a release ends what runs, and says so to what waits', async () => {
    const read = await terminal('80x20+0+0');
    const host = desk();
    const { displays } = await host.call('computer.displays', {});
    const driver = await host.driver('koda-desk', displays[0]!);
    await driver.move({ x: 100, y: 100 });
    const asked = [driver.type('a'.repeat(100), 50), driver.type('b', 0)];
    const answers = Promise.allSettled(asked);
    await seen(read).toContain('aa');
    await driver.releaseAll();
    expect((await answers).map(({ status }) => status)).toEqual(['rejected', 'rejected']);
    await driver.type('c', 0);
    await seen(read).toMatch(/^a+c$/);
  });

  it('sees what somebody else does, and not what it did itself', async () => {
    const [host, person] = [desk(), desk()];
    const { displays } = await host.call('computer.displays', {});
    const driver = await host.driver('koda-desk', displays[0]!);
    const mouse = await person.driver('koda-desk', displays[0]!);
    await driver.move({ x: 300, y: 300 });
    await wait(300);
    const own = await host.activity();
    expect(own.lastInjectedAt).toBeGreaterThan(realClock.monotonic() - 2_000);
    const known = own.personAt ?? 0;
    await wait(300);
    const at = realClock.monotonic();
    await mouse.move({ x: 500, y: 300 });
    await wait(150);
    const after = await host.activity();
    expect(after.cursor).toEqual({ x: 500, y: 300 });
    expect(after.personAt).toBeGreaterThan(known);
    expect(Math.abs((after.personAt ?? 0) - at)).toBeLessThan(150);
  });

  it('lets go of every key when its peer goes', async () => {
    const read = await terminal('80x20+0+0', true);
    const gone = pipe();
    const host = desk(() => gone);
    const { displays } = await host.call('computer.displays', {});
    const driver = await host.driver('koda-desk', displays[0]!);
    await driver.down({ x: 63, y: 32 }, 'left');
    await seen(read).toContain('\u001b[<0;11;3M');
    const over = ended(gone.child as ReturnType<typeof start>);
    // Nobody reads the answer to its last question.
    gone.stdout.destroy();
    gone.stdin.end('{"id":99,"op":"cursor"}\n');
    expect((await over).code).toBe(0);
    await seen(read).toContain('\u001b[<0;11;3m');
  });

  it('has no screen without a display, or without its sign-in', async () => {
    const said = async (own: Record<string, string>) =>
      (await run('koda-desk', ['stdio'], '', own)).out;
    const none = '{"event":"no-display","protocol":1}\n';
    expect(await said({ HOME: dir })).toBe(none);
    expect(await said({ ...env, XAUTHORITY: join(dir, 'none') })).toBe(none);
    // The screen of whoever came over SSH.
    expect(await said({ ...env, DISPLAY: 'localhost:10.0' })).toBe(none);
    await expect(
      desk(() => pipe(['stdio'], { HOME: dir })).call('computer.displays', {}),
    ).rejects.toMatchObject({ code: 'computer.unsupported' });
  });

  it('takes the display and the sign-in as arguments too', async () => {
    const { DISPLAY = '', XAUTHORITY = '' } = env;
    const said = async (args: string[]) =>
      (await run('koda-desk', ['stdio', ...args], '', { HOME: dir, DISPLAY: ':0' })).out;
    expect(await said([DISPLAY, XAUTHORITY])).toBe('{"event":"ready","protocol":1}\n');
    expect(await said([DISPLAY, join(dir, 'none')])).toBe('{"event":"no-display","protocol":1}\n');
  });

  describe('over its socket', () => {
    const socket = join(dir, 'desk.sock');
    const secret = join(dir, 'desk.token');
    const token = randomBytes(32).toString('hex');
    let server: ReturnType<typeof start>;

    beforeAll(async () => {
      writeFileSync(secret, token, { mode: 0o600 });
      server = start('koda-desk', ['listen', socket, secret], env);
      children.add(server);
      while (!existsSync(socket)) await wait(30);
    });
    /** What it answers before it closes the connection, or `open` while it does not. */
    async function said(first: string, more = ''): Promise<string> {
      const peer: Socket = connect(socket);
      let text = '';
      peer.on('data', (part) => (text += part.toString()));
      peer.on('error', () => undefined);
      const closed = new Promise<string>((done) => peer.once('close', () => done(text)));
      peer.write(first + more);
      const answer = await Promise.race([closed, wait(4_000).then(() => `open ${text}`)]);
      peer.destroy();
      return answer;
    }

    it('L23 AC 32: closes a connection without the token of this start, and answers nothing', async () => {
      expect(statSync(socket).mode & 0o777).toBe(0o600);
      const ask = '\n{"id":1,"op":"displays"}\n';
      expect(await said('')).toBe('');
      expect(await said('{"id":1,"op":"displays"}\n'.padEnd(80, ' '))).toBe('');
      expect(await said(randomBytes(32).toString('hex'), ask)).toBe('');
      expect(await said(token.slice(0, -1), ask)).toBe('');
      expect(await said(token, ask)).toMatch(/^open {"event":"ready".*\n{"id":1,"ok":true/);
    });

    it('L23 §5.11: carries everything for a peer that has only pipes', async () => {
      const bridge = pipe(['connect', socket, secret], { HOME: dir });
      const read = await terminal('80x20+0+0', true);
      const host = desk(() => bridge);
      const { displays } = await host.call('computer.displays', {});
      expect((await picture(host)).bitmap).toHaveLength(800 * 600 * 4);
      const driver = await host.driver('koda-desk', displays[0]!);
      await driver.down({ x: 63, y: 32 }, 'left');
      await seen(read).toContain('\u001b[<0;11;3M');
      // It is killed, so it says nothing more. The one that listens lets go.
      bridge.child.kill('SIGKILL');
      await seen(read).toContain('\u001b[<0;11;3m');

      const old = join(dir, 'old.token');
      writeFileSync(old, randomBytes(32).toString('hex'), { mode: 0o600 });
      const refused = await run('koda-desk', ['connect', socket, old], '', { HOME: dir });
      expect(refused.out).toBe('');
      const none = await run('koda-desk', ['connect', socket, join(dir, 'none')], '', {});
      expect(none).toMatchObject({ code: 64, out: '' });
    });

    it('L23 §5.11: loses no connection while many pictures go through it', async () => {
      // A piece that arrives as a millisecond ends is no end of the connection.
      const host = desk(() => pipe(['connect', socket, secret], { HOME: dir }));
      for (let turn = 0; turn < 150; turn += 1)
        expect((await picture(host)).bitmap).toHaveLength(800 * 600 * 4);
    });

    it('takes no token from a file that others can read, and leaves a file in its way alone', async () => {
      const loose = join(dir, 'loose');
      writeFileSync(loose, token, { mode: 0o644 });
      expect((await run('koda-desk', ['listen', join(dir, 'a.sock'), loose], '', env)).code).toBe(
        64,
      );
      const file = join(dir, 'kept');
      writeFileSync(file, 'kept');
      expect((await run('koda-desk', ['listen', file, secret], '', env)).code).toBe(73);
      expect(readFileSync(file, 'utf8')).toBe('kept');
    });

    it('takes its socket away when it ends', async () => {
      const over = ended(server);
      server.kill('SIGTERM');
      expect((await over).code).toBe(0);
      expect(existsSync(socket)).toBe(false);
    });
  });
});
