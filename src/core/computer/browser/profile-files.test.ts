import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tempDir } from '../../kernel/testing';
import { chromiumExecutable, findChannel } from './channels';
import { allowedDocument, endpointOf } from './document-guard';
import { launchOptions, windowName } from './launch-args';
import { writeWebrtcPreference } from './preferences';
import { createProfileFolders } from './profile-folder';
import { lockedByBrowser, programOf } from './profile-lock';

const ID = 'bpr_01JM0CK0000000000000000001';
const posix = process.platform !== 'win32';

let t: ReturnType<typeof tempDir>;
let root: string;
beforeEach(() => {
  t = tempDir();
  root = join(t.path, 'browser-profiles');
});
afterEach(() => t.cleanup());

describe('the folder of a profile (L23 §2.1, R4492)', () => {
  it.each(['../x', 'bpr_../../x', ID.toLowerCase(), 'agt_01JM0CK0000000000000000001', ''])(
    'takes no path from the id %s',
    async (id) => {
      const folders = createProfileFolders(root);
      expect(() => folders.path(id)).toThrow('core.internal');
      await expect(folders.prepare(id)).rejects.toThrow('core.internal');
      expect(existsSync(root)).toBe(false);
    },
  );

  it.skipIf(!posix)('makes it for the person alone, also when it was open to others', async () => {
    const folders = createProfileFolders(root);
    mkdirSync(join(root, ID), { recursive: true, mode: 0o755 });
    const dir = await folders.prepare(ID);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(root).mode & 0o777).toBe(0o700);
  });

  it.skipIf(!posix)('refuses a link in its place, and removes only the link', async () => {
    const elsewhere = join(t.path, 'elsewhere');
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, 'keep'), 'x');
    mkdirSync(root);
    symlinkSync(elsewhere, join(root, ID));
    const folders = createProfileFolders(root);
    await expect(folders.prepare(ID)).rejects.toThrow('core.internal');
    expect(folders.exists(ID)).toBe(false);
    expect(await folders.sizeOf(ID)).toBe(0);
    await folders.remove(ID);
    expect(readdirSync(root)).toEqual([]);
    expect(readdirSync(elsewhere)).toEqual(['keep']);
  });

  it('measures and removes it, and sweeps what an interrupted removal left', async () => {
    const folders = createProfileFolders(root);
    const dir = await folders.prepare(ID);
    mkdirSync(join(dir, 'Default'));
    writeFileSync(join(dir, 'Default/Cookies'), Buffer.alloc(1_000));
    writeFileSync(join(dir, 'Local State'), Buffer.alloc(24));
    expect(await folders.sizeOf(ID)).toBe(1_024);
    await folders.remove(ID);
    await folders.remove(ID);
    expect(readdirSync(root)).toEqual([]);
    mkdirSync(join(root, `${ID}.deleted`));
    await folders.sweep();
    expect(readdirSync(root)).toEqual([]);
  });

  const lock = (target: string) => {
    mkdirSync(root, { recursive: true });
    for (const name of ['SingletonLock', 'SingletonCookie', 'SingletonSocket'])
      symlinkSync(target, join(root, name));
    writeFileSync(join(root, 'Local State'), '{}');
  };

  it
    .skipIf(!posix)
    .each([
      '/opt/google/chrome/chrome',
      '/data/ms-playwright/chromium-1243/chrome-linux64/chrome',
      '/usr/lib/chromium/chromium (deleted)',
      '/opt/microsoft/msedge/msedge',
      '/data/chrome-headless-shell-linux64/chrome-headless-shell',
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/data/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
    ])('R4526: a lock counts while %s runs with its number, whatever its host', async (program) => {
    lock('another-name-4242');
    const command = `${program}\0--user-data-dir=${root}\0--headless`;
    const programOf = vi.fn(() => Promise.resolve({ path: program, command }));
    expect(await lockedByBrowser(root, programOf)).toBe(true);
    expect(programOf).toHaveBeenCalledWith(4242);
    expect(readdirSync(root)).toHaveLength(4);
  });

  it.skipIf(!posix).each([
    ['a dead process', `${hostname()}-4242`, null],
    ['a dead process of another host name', 'old-name.local-4242', null],
    ['a number that another program got', `${hostname()}-4242`, '/usr/bin/vim'],
    ['a program in a folder of that name', `${hostname()}-4242`, '/home/chrome/bin/node'],
    ['no number', 'nonsense', '/opt/google/chrome/chrome'],
    ['a number that is no process', `${hostname()}-0`, '/opt/google/chrome/chrome'],
  ])('R4526: the lock of %s goes away, and nothing else', async (_title, target, program) => {
    lock(target);
    const found = program === null ? null : { path: program, command: `x --user-data-dir=${root}` };
    expect(await lockedByBrowser(root, () => Promise.resolve(found))).toBe(false);
    expect(readdirSync(root)).toEqual(['Local State']);
  });

  it.skipIf(!posix).each([
    [
      'the own browser of the person',
      () => '/opt/google/chrome/chrome --profile-directory=Default',
    ],
    ['a browser of another profile', () => `chrome --user-data-dir=${root}-2`],
  ])('R5227: the lock whose number went to %s goes away', async (_title, command) => {
    lock(`${hostname()}-4242`);
    const found = { path: '/opt/google/chrome/chrome', command: command() };
    expect(await lockedByBrowser(root, () => Promise.resolve(found))).toBe(false);
    expect(readdirSync(root)).toEqual(['Local State']);
  });

  it.skipIf(!posix)('R5227: a browser whose command cannot be read keeps the lock', async () => {
    lock(`${hostname()}-4242`);
    const found = { path: '/opt/google/chrome/chrome', command: null };
    expect(await lockedByBrowser(root, () => Promise.resolve(found))).toBe(true);
    expect(readdirSync(root)).toHaveLength(4);
  });

  it('a profile without a lock is free', async () => {
    mkdirSync(root);
    const programOf = vi.fn(() =>
      Promise.resolve({ path: '/opt/google/chrome/chrome', command: null }),
    );
    expect(await lockedByBrowser(root, programOf)).toBe(false);
    expect(programOf).not.toHaveBeenCalled();
  });

  it.skipIf(process.platform !== 'linux')('reads the program of a process of Linux', async () => {
    const run = vi.fn();
    const ask = programOf('linux', { run });
    expect(await ask(process.pid)).toEqual({
      path: realpathSync(process.execPath),
      command: expect.stringContaining('\0') as string,
    });
    expect(await ask(2 ** 30)).toBeNull();
    expect(await programOf('win32', { run })(process.pid)).toBeNull();
    expect(run).not.toHaveBeenCalled();
  });

  it('asks ps on macOS, with the number as an argument', async () => {
    const said = (stdout: string) => ({ exitCode: 0, stdout, stderr: '', notFound: false });
    const run = vi.fn((_program: string, args: readonly string[]) =>
      Promise.resolve(
        said(
          args.includes('comm=') ? '/Applications/Google Chrome\n' : 'chrome --user-data-dir=/x\n',
        ),
      ),
    );
    const ask = programOf('darwin', { run });
    expect(await ask(4242)).toEqual({
      path: '/Applications/Google Chrome',
      command: 'chrome --user-data-dir=/x',
    });
    expect(run).toHaveBeenCalledWith('/bin/ps', ['-ww', '-o', 'comm=', '-p', '4242'], 2_000);
    run.mockResolvedValue({ ...said(''), exitCode: 1 });
    expect(await ask(4242)).toBeNull();
  });
});

describe('the preferences of a profile (L23 §5.1, R4457)', () => {
  const file = () => join(root, 'Default/Preferences');
  const seed = (text: string) => {
    mkdirSync(join(root, 'Default'), { recursive: true });
    writeFileSync(file(), text);
  };
  const rule = { ip_handling_policy: 'disable_non_proxied_udp', udp_port_range: '' };

  it('L23 AC 30: writes the WebRTC rule into a new profile', async () => {
    await writeWebrtcPreference(root);
    expect(JSON.parse(readFileSync(file(), 'utf8'))).toEqual({ webrtc: rule });
    expect(readdirSync(join(root, 'Default'))).toEqual(['Preferences']);
  });

  it('changes the two keys and keeps every other one', async () => {
    seed('{"a":{"b":[1]},"webrtc":{"ip_handling_policy":"default","multiple_routes":true}}');
    await writeWebrtcPreference(root);
    expect(JSON.parse(readFileSync(file(), 'utf8'))).toEqual({
      a: { b: [1] },
      webrtc: { ...rule, multiple_routes: true },
    });
  });

  it.each(['{"a":', '[]', 'null', '{"webrtc":1}'])(
    'a file with %s stops the start and stays as it is',
    async (text) => {
      seed(text);
      await expect(writeWebrtcPreference(root)).rejects.toMatchObject({
        code: 'browser.page_failed',
        messageRef: { params: { reason: 'preferences' } },
      });
      expect(readFileSync(file(), 'utf8')).toBe(text);
      expect(readdirSync(join(root, 'Default'))).toEqual(['Preferences']);
    },
  );

  it.skipIf(!posix)('never writes through a link', async () => {
    const other = join(t.path, 'other.json');
    writeFileSync(other, '{}');
    mkdirSync(join(root, 'Default'), { recursive: true });
    symlinkSync(other, file());
    await expect(writeWebrtcPreference(root)).rejects.toThrow('browser.page_failed');
    expect(readFileSync(other, 'utf8')).toBe('{}');
  });
});

describe('launch options (L23 §5.1)', () => {
  const base = {
    executablePath: '/x/chrome',
    headless: true,
    listener: { port: 4_000, username: 'koda', password: 'canary-password' },
    downloadsPath: '/x/dl',
    agentName: 'Ada',
    env: { PATH: '/bin' },
  };

  it('L23 AC 30: passes the two WebRTC switches and turns QUIC off', () => {
    expect(launchOptions(base).args).toEqual([
      '--disable-quic',
      '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
      '--webrtc-ip-handling-policy=disable_non_proxied_udp',
    ]);
  });

  it('keeps the sandbox, the environment and the credentials where they belong', () => {
    const options = launchOptions(base);
    expect(options).toMatchObject({
      chromiumSandbox: true,
      env: { PATH: '/bin' },
      serviceWorkers: 'block',
      handleSIGINT: false,
      handleSIGTERM: false,
      handleSIGHUP: false,
      proxy: { server: 'http://127.0.0.1:4000', bypass: '<-loopback>' },
    });
    expect(JSON.stringify([options.args, options.proxy?.server])).not.toContain('canary');
  });

  it('L23 AC 32: starts through koda-disclaim on a Mac host, which reads the program beside', () => {
    const options = launchOptions({ ...base, disclaim: '/koda/koda-disclaim' });
    expect(options).toMatchObject({
      executablePath: '/koda/koda-disclaim',
      env: { PATH: '/bin', KODA_DISCLAIM_RUN: '/x/chrome' },
    });
    expect(launchOptions(base)).toMatchObject({ executablePath: '/x/chrome', env: base.env });
  });

  it('names the window after the agent, in one short line', () => {
    expect(launchOptions({ ...base, headless: false }).args).toContain(
      '--window-name=[Koda · Ada]',
    );
    expect(windowName('A\nd\u202ea')).toBe('[Koda · A d a]');
    expect(windowName(null)).toBe('[Koda]');
    expect(windowName('x'.repeat(200)).length).toBeLessThan(80);
  });
});

describe('Chrome and Edge', () => {
  it('finds them at their fixed places only', () => {
    const at = (platform: NodeJS.Platform, env: Record<string, string>, path: string) =>
      findChannel('chrome', { platform, env, isFile: (candidate) => candidate === path });
    expect(at('linux', {}, '/opt/google/chrome/chrome')).toBe('/opt/google/chrome/chrome');
    expect(at('linux', { PATH: '/evil' }, '/evil/chrome')).toBeNull();
    const win = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
    expect(at('win32', { ProgramFiles: 'C:\\Program Files' }, win)).toBe(win);
    expect(at('win32', { ProgramFiles: 'Program Files' }, win)).toBeNull();
    expect(at('freebsd', {}, '/opt/google/chrome/chrome')).toBeNull();
  });

  it('knows the layout of each archive', () => {
    expect(chromiumExecutable('linux', 'x64')).toBe(join('chrome-linux64', 'chrome'));
    expect(chromiumExecutable('darwin', 'arm64')).toContain('chrome-mac-arm64');
    expect(chromiumExecutable('win32', 'arm64')).toBe(join('chrome-win64', 'chrome.exe'));
    expect(chromiumExecutable('aix', 'x64')).toBeNull();
  });
});

describe('documents', () => {
  it.each(['http://a.test/', 'https://a.test/', 'about:blank', 'about:srcdoc', 'about:blank#x'])(
    'allows %s',
    (url) => expect(allowedDocument(url)).toBe(true),
  );
  it.each([
    'file:///etc/passwd',
    'chrome://settings',
    'devtools://x',
    'view-source:http://a.test/',
    'javascript:alert(1)',
    'data:text/html,x',
    'about:version',
    'blob:null/x',
    'ftp://a.test/',
    'FILE:///x',
    '',
  ])('refuses %s', (url) => expect(allowedDocument(url)).toBe(false));

  it('names the endpoint like the listener', () => {
    expect(endpointOf('http://LOCALHOST./x')).toBe('localhost:80');
    expect(endpointOf('https://[::1]/')).toBe('::1:443');
    expect(endpointOf('http://a.test:8080/')).toBe('a.test:8080');
    expect(endpointOf('about:blank')).toBeNull();
  });
});
