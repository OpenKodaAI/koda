import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { realClock } from '../../kernel';
import { tempDir, testKernel } from '../../kernel/testing';
import { atConsole, createMacDesk } from './desk-mac';
import { fakeChildren } from '../../../../test/fixtures/desk-children';

/** `Koda Desk.app` as the Core of a Mac starts it (L23 §5.11). */

const NS = 'ABCDEFGHJKMNPQRSTVWXYZ2345';
const LABEL = `dev.koda.desk.${NS}`;
const HASH = 'c'.repeat(64);
const settled = () => new Promise<void>((done) => void realClock.setTimer(20, done));

function mac({ present = true, hash = HASH, mark = `${HASH}\n`, refused = 0 } = {}) {
  const { path: home, cleanup } = tempDir('koda ada & co ');
  onTestFinished(cleanup);
  const [folder, run] = [join(home, 'desk'), join(home, 'run')];
  mkdirSync(folder);
  writeFileSync(join(folder, 'app.sha256'), mark);
  const { clock } = testKernel();
  let left = refused;
  let tokens = 0;
  const now = { present, hash: hash as string | undefined };
  const children = fakeChildren((command, args) => {
    if (command !== '/bin/launchctl') return 'serves';
    // The first start has nothing to end.
    if (args[0] === 'bootout') return { code: 3 };
    return { code: left-- > 0 ? 5 : 0 };
  });
  const open = createMacDesk({
    ...{ clock, uid: 501, folder, run, namespace: NS, spawn: children.spawn },
    random: (bytes) => Buffer.alloc(bytes, (tokens += 1)),
    hashOf: () => Promise.resolve(now.hash),
    present: () => Promise.resolve(now.present),
  });
  const words = () => children.started.map(({ args }) => args[0]);
  const program = join(folder, 'Koda Desk.app/Contents/MacOS/koda-desk');
  const files = {
    ...{ socket: join(run, 'desk.sock'), token: join(run, 'desk.token') },
    agent: join(run, 'desk.plist'),
  };
  return { ...children, clock, open, words, now, program, ...files };
}

describe.skipIf(process.platform === 'win32')('Koda Desk.app at the screen of a Mac', () => {
  it('L23 AC 32: is started by launchd in the session of the person, and answers a token of this start only', async () => {
    const { open, started, lines, program, socket, token, agent } = mac();
    const desk = await open();
    expect(lines()).toEqual([
      `bootout gui/501/${LABEL}`,
      `bootstrap gui/501 ${agent}`,
      `connect ${socket} ${token}`,
    ]);
    // The Core never starts the half that has the permissions, only the one that carries the lines.
    expect(started.map(({ command }) => command)).toEqual([
      ...['/bin/launchctl', '/bin/launchctl', program],
    ]);
    expect(desk.stdout).toBe(started[2]?.stdout);
    const first = readFileSync(token, 'utf8');
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    for (const file of [token, agent]) expect(statSync(file).mode & 0o777).toBe(0o600);

    const text = readFileSync(agent, 'utf8');
    expect(text).toContain(`<string>${LABEL}</string>`);
    expect(text).toMatch(/koda ada &#38; co [^<]*MacOS\/koda-desk<\/string>\n\s*<string>listen</);
    expect(text).toContain('<string>Aqua</string>');
    // The token is in a file that only this user reads, and never in a list of programs.
    expect(text).not.toContain(first);
    expect(lines().join()).not.toContain(first);

    desk.close();
    expect(started[2]?.stopped).toBe(true);
    await open();
    expect(readFileSync(token, 'utf8')).not.toBe(first);
  });

  it('L23 AC 32: starts nothing when somebody else or nobody is at the screen', async () => {
    const { open, started } = mac({ present: false });
    await expect(open()).rejects.toMatchObject({ code: 'computer.unattended_denied' });
    expect(started).toEqual([]);
  });

  it.each([
    ['changed', { hash: 'd'.repeat(64) }],
    ['without the mark of the desktop', { mark: '' }],
    ['with a mark that is none', { mark: 'yes\n', hash: 'yes' }],
  ])('L29 AC 25: starts no app that is %s', async (_, how) => {
    const { open, started, now } = mac(how);
    await expect(open()).rejects.toMatchObject({ code: 'computer.unsupported' });
    now.hash = undefined;
    await expect(open()).rejects.toMatchObject({ code: 'computer.unsupported' });
    expect(started).toEqual([]);
  });

  it('waits while launchd still ends the one before, and not for ever', async () => {
    const slow = mac({ refused: 2 });
    const opening = slow.open();
    for (let i = 0; i < 2; i++) {
      await settled();
      slow.clock.advance(500);
    }
    await opening;
    expect(slow.words()).toEqual(['bootout', 'bootstrap', 'bootstrap', 'bootstrap', 'connect']);

    const never = mac({ refused: 99 });
    const refused = expect(never.open()).rejects.toMatchObject({ code: 'computer.driver_failed' });
    for (let i = 0; i < 6; i++) {
      await settled();
      never.clock.advance(500);
    }
    await refused;
    expect(never.words().filter((word) => word === 'bootstrap')).toHaveLength(6);
    expect(never.words()).not.toContain('connect');
  });

  it('knows who is at the screen by the owner of the console', async () => {
    const { path, cleanup } = tempDir();
    onTestFinished(cleanup);
    const console = join(path, 'console');
    writeFileSync(console, '');
    const uid = process.getuid?.() ?? 0;
    expect(await atConsole(uid, console)).toBe(true);
    expect(await atConsole(uid + 1, console)).toBe(false);
    expect(await atConsole(uid, join(path, 'none'))).toBe(false);
  });
});
