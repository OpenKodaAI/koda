import { spawnSync, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { release, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { createDeskHost } from '../../src/core/computer/desk/host';
import type { DeskPipe } from '../../src/core/computer/desk/pipe';
import { hashApp, unpackApp } from '../../src/core/hosts/install/app-file';
import { realClock } from '../../src/core/kernel';
import { ended, run, start, target } from './program';

/**
 * `Koda Desk.app` on a real Mac (L23 §5.11). A person gives its permissions, and nobody does in CI,
 * so each test that needs one also says what happens without it.
 */

const mac = process.platform === 'darwin' && target.startsWith('darwin-');
const out = resolve(import.meta.dirname, '../../out/helpers');
const codesign = (...line: string[]) => spawnSync('/usr/bin/codesign', line, { encoding: 'utf8' });

describe.skipIf(!mac)('Koda Desk.app', { timeout: 60_000 }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'koda-desk-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it.each(['darwin-arm64', 'darwin-x64'])(
    'L29 AC 25: codesign accepts the app of %s, and no longer after one byte more',
    (one) => {
      const app = join(out, one, 'app/Koda Desk.app');
      const strict = ['--verify', '--deep', '--strict'];
      expect(codesign(...strict, app)).toMatchObject({ status: 0 });
      // The permissions hang on this name (L23 §5.11).
      expect(codesign('--display', '--verbose=2', app).stderr).toContain(
        'Identifier=dev.koda.desk\n',
      );
      const copy = join(dir, `${one}.app`);
      cpSync(app, copy, { recursive: true });
      expect(codesign(...strict, copy)).toMatchObject({ status: 0 });
      appendFileSync(join(copy, 'Contents/Info.plist'), '\n');
      expect(codesign(...strict, copy).status).not.toBe(0);
    },
  );

  it.each(['darwin-arm64', 'darwin-x64'])(
    'L29 AC 25: the one file of %s is this app, with the hash of the manifest',
    async (one) => {
      const packed = readFileSync(join(out, one, 'koda-desk'));
      const manifest = JSON.parse(readFileSync(join(out, one, 'manifest.json'), 'utf8')) as Record<
        string,
        { size: number; sha256: string }
      >;
      const sha256 = createHash('sha256').update(packed).digest('hex');
      expect(manifest['koda-desk']).toMatchObject({ size: packed.length, sha256 });
      expect(await hashApp(join(out, one, 'app/Koda Desk.app'))).toBe(sha256);
      expect(unpackApp(packed)?.map(({ path }) => path)).toEqual([
        'Contents/Info.plist',
        'Contents/MacOS/koda-desk',
        'Contents/_CodeSignature/CodeResources',
      ]);
    },
  );

  it('L23 AC 32: checks itself and says which permission a person has to give', async () => {
    const { code, out: said } = await run('koda-desk', ['selftest'], '');
    expect({ code, ...(JSON.parse(said) as object) }).toEqual({
      ...{ code: 0, helper: 'koda-desk', protocol: 1 },
      screen: expect.toBeOneOf(['granted', 'permission_required']) as string,
      accessibility: expect.toBeOneOf(['granted', 'permission_required']) as string,
    });
  });

  it('refuses other words', async () => {
    const code = async (...args: string[]) => (await run('koda-desk', args, '')).code;
    expect(await code()).toBe(64);
    expect(await code('session')).toBe(64);
    expect(await code('stdio', ':0')).toBe(64);
    expect(await code('listen', join(dir, 'a.sock'))).toBe(64);
    expect(await code('listen', join(dir, 'a.sock'), join(dir, 'none'))).toBe(64);
  });
});

const flags = mac
  ? (JSON.parse((await run('koda-desk', ['selftest'], '')).out) as Record<string, string>)
  : {};
const [sees, acts] = [flags['screen'] === 'granted', flags['accessibility'] === 'granted'];
/** The first line says whether somebody is logged in at the screen. */
const there = mac && (await run('koda-desk', ['stdio'], '')).out.includes('"ready"');

// The log of CI tells which half of the program was seen at work.
if (mac)
  console.warn(
    `Koda Desk.app: Darwin ${release()}, at a screen: ${there}, picture: ${sees}, input: ${acts}`,
  );

describe.skipIf(!there)('Koda Desk.app at a screen', { timeout: 60_000 }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'koda-desk-'));
  const children = new Set<ChildProcess>();
  const hosts = new Set<ReturnType<typeof createDeskHost>>();
  function child(args: string[]) {
    const one = start('koda-desk', args, { HOME: dir });
    children.add(one);
    one.once('exit', () => children.delete(one));
    one.stderr.resume();
    return one;
  }
  function desk(args = ['stdio']) {
    const one = child(args);
    const pipe: DeskPipe = {
      ...{ stdin: one.stdin, stdout: one.stdout, close: () => one.stdin.end() },
    };
    const host = createDeskHost({
      ...{ clock: realClock, open: () => Promise.resolve(pipe) },
      ...{ locale: () => 'pt-BR', asksPerson: true },
    });
    hosts.add(host);
    return host;
  }
  const first = async (host: ReturnType<typeof desk>) => {
    const { displays } = await host.call('computer.displays', {});
    const display = displays.find(({ primary }) => primary);
    if (!display) throw new Error('no screen');
    return display;
  };
  afterEach(() => {
    for (const host of hosts) host.close();
    hosts.clear();
  });
  afterAll(() => {
    for (const one of children) one.kill('SIGKILL');
    rmSync(dir, { recursive: true, force: true });
  });

  it('L23 §5.11: tells the screens in points and the permissions as they are', async () => {
    const host = desk();
    const display = await first(host);
    expect(display).toMatchObject({ x: 0, y: 0, primary: true });
    expect(display.widthPx).toBeGreaterThan(600);
    expect(display.scale).toBeGreaterThanOrEqual(1);
    expect(await host.call('computer.permissions', {})).toEqual({
      screen: sees ? 'granted' : 'denied',
      accessibility: acts ? 'granted' : 'denied',
    });
  });

  it.runIf(sees)(
    'L23 §5.11: gives a picture of the size that it says, without its sign',
    async () => {
      const host = desk();
      const { id: displayId, widthPx, heightPx } = await first(host);
      const shot = () => host.call('computer.capture', { displayId, size: { widthPx, heightPx } });
      const { bitmap } = await shot();
      expect(bitmap).toHaveLength(widthPx * heightPx * 4);
      await expect(host.call('computer.selfTest', { kind: 'capture' })).resolves.toEqual({
        ok: true,
      });
    },
  );

  it.runIf(!sees)('L23 §5.11: gives no picture without the permission', async () => {
    const host = desk();
    const { id: displayId, widthPx, heightPx } = await first(host);
    const size = { widthPx, heightPx };
    await expect(host.call('computer.capture', { displayId, size })).rejects.toMatchObject({
      code: 'computer.driver_failed',
    });
  });

  it.runIf(acts)('L23 §5.11: moves the pointer and knows that it was Koda', async () => {
    const host = desk();
    const driver = await host.driver('koda-desk', await first(host));
    await driver.move({ x: 200, y: 150 });
    expect(await driver.cursor()).toEqual({ x: 200, y: 150 });
    await driver.move({ x: 260, y: 190 });
    expect((await host.activity()).cursor).toEqual({ x: 260, y: 190 });
    await expect(host.call('computer.selfTest', { kind: 'input' })).resolves.toEqual({ ok: true });
  });

  it('shows its sign and goes on with what it is asked', async () => {
    const host = desk();
    const display = await first(host);
    await host.call('computer.indicator.show', {
      ...{ sessionId: 'cus_00000000000000000000000000' as never, displayId: display.id },
      ...{ agentName: 'Ana 😀 "Silva"', actionKey: null },
    });
    await host.call('computer.indicator.update', {
      ...{ sessionId: 'cus_00000000000000000000000000' as never, agentName: 'Ana' },
      actionKey: 'computer.desktop.action.pointer',
    });
    expect(await first(host)).toEqual(display);
  });

  it('L23 AC 32: works through its socket for a peer with the token of this start only', async () => {
    const [socket, secret] = [join(dir, 'desk.sock'), join(dir, 'desk.token')];
    writeFileSync(secret, randomBytes(32).toString('hex'), { mode: 0o600 });
    const listener = child(['listen', socket, secret]);
    await vi.waitFor(() => expect(existsSync(socket)).toBe(true), { timeout: 10_000 });
    const host = desk(['connect', socket, secret]);
    expect((await first(host)).primary).toBe(true);
    host.close();

    const old = join(dir, 'old.token');
    writeFileSync(old, randomBytes(32).toString('hex'), { mode: 0o600 });
    expect((await run('koda-desk', ['connect', socket, old], '')).out).toBe('');
    const over = ended(listener);
    listener.kill('SIGTERM');
    expect((await over).code).toBe(0);
    expect(existsSync(socket)).toBe(false);
  });
});
