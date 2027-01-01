import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { realClock } from '../../kernel';
import { tempDir, testKernel } from '../../kernel/testing';
import { createWindowsDesk } from './desk-windows';
import { fakeChildren } from '../../../../test/fixtures/desk-children';

/** `koda-desk.exe` as the Core of a Windows host starts it (L23 §5.11, L24b §5.30). */

const NS = 'ABCDEFGHJKMNPQRSTVWXYZ2345';
const PIPE = 'ab'.repeat(16);
const TASK = `koda-desk-${NS}`;
const USER = 'S-1-5-21-1004336348-1177238915-682003330-1001';
const settled = () => new Promise<void>((done) => void realClock.setTimer(20, done));

function host({
  session = `{"session":"active","user":"${USER}"}\n`,
  create = 0,
  run = 0,
  placed = true,
  says = 'ends',
}: {
  session?: string;
  create?: number;
  run?: number;
  placed?: boolean;
  says?: 'ends' | 'hangs';
} = {}) {
  const { path: home, cleanup } = tempDir('koda ada & co ');
  onTestFinished(cleanup);
  const [bin, runFolder] = [join(home, 'bin'), join(home, 'run')];
  const folder = join(bin, createHash('sha256').update('desk').digest('hex'));
  mkdirSync(folder, { recursive: true });
  const program = join(folder, 'koda-desk.exe');
  if (placed) writeFileSync(program, 'desk');
  const { clock } = testKernel();
  /** What Windows is given. */
  let task = '';
  const children = fakeChildren((command, args) => {
    if (command === program) {
      if (args[0] === 'bridge') return 'serves';
      return says === 'hangs' ? 'hangs' : { code: 0, words: session };
    }
    const file = args[args.indexOf('/XML') + 1];
    if (args[0] === '/Create' && file) task = readFileSync(file, 'utf16le');
    return { code: args[0] === '/Create' ? create : args[0] === '/Run' ? run : 0 };
  });
  const open = createWindowsDesk({
    ...{ clock, bin, run: runFolder, namespace: NS, systemRoot: 'C:\\Windows' },
    ...{ random: (bytes) => Buffer.alloc(bytes, 0xab), spawn: children.spawn },
  });
  const words = () => children.started.map(({ args }) => args[0]);
  return { ...children, clock, program, open, words, run: runFolder, task: () => task };
}
const UNATTENDED = { code: 'computer.unattended_denied' };
const FAILED = { code: 'computer.driver_failed' };

describe('koda-desk at the screen of a Windows host', () => {
  it('L23 AC 32: is started by Windows in the session of the person, for a pipe that nobody can guess', async () => {
    const { open, started, words, program, task, run } = host();
    const desk = await open();
    expect(words()).toEqual(['session', 'bridge', '/Create', '/Run']);
    expect(started[1]).toMatchObject({ command: program, args: ['bridge', PIPE] });
    expect(started[2]).toMatchObject({ command: 'C:\\Windows\\System32\\schtasks.exe' });
    expect(started[3]?.args).toEqual(['/Run', '/TN', TASK]);

    const text = task();
    expect(text.charCodeAt(0)).toBe(0xfeff);
    expect(text).toContain(`<UserId>${USER}</UserId>`);
    // Only while the person is logged in, and with no more rights than their programs have.
    expect(text).toContain('<LogonType>InteractiveToken</LogonType>');
    expect(text).toContain('<RunLevel>LeastPrivilege</RunLevel>');
    expect(text).toContain('koda ada &#38; co ');
    expect(text).toContain(`<Arguments>join ${PIPE}</Arguments>`);
    // The name of the pipe is in no file any more.
    expect(readdirSync(run)).toEqual([]);

    // What goes through is what the other one says, the first word too.
    const heard: string[] = [];
    desk.stdout.on('data', (data: Buffer) => heard.push(data.toString()));
    started[1]?.stdout.write('{"event":"ready","protocol":1}\n');
    await settled();
    expect(heard.join('')).toBe('{"event":"ready","protocol":1}\n');
    expect(started.at(-1)?.args).toEqual(['/Delete', '/TN', TASK, '/F']);
    started[1]?.stdout.write('more');
    await settled();
    expect(heard.join('')).toContain('more');
    expect(words().filter((word) => word === '/Delete')).toHaveLength(1);
    desk.close();
    expect(started[1]?.stopped).toBe(true);
  });

  it.each(['locked', 'none'])(
    'L23 AC 32: starts nothing when the session of the person is %s',
    async (session) => {
      const { open, words } = host({ session: `{"session":"${session}","user":"${USER}"}\n` });
      await expect(open()).rejects.toMatchObject(UNATTENDED);
      expect(words()).toEqual(['session']);
    },
  );

  it.each([
    ['another word', `{"session":"yes","user":"${USER}"}`],
    ['no user', '{"session":"active","user":"Ada</UserId>"}'],
    ['nothing', ''],
  ])('does not believe a program that says %s', async (_, session) => {
    const { open, words } = host({ session });
    await expect(open()).rejects.toMatchObject(FAILED);
    expect(words()).toEqual(['session']);
  });

  it.each([
    ['create', { create: 1 }, ['session', 'bridge', '/Create', '/Delete']],
    ['start', { run: 1 }, ['session', 'bridge', '/Create', '/Run', '/Delete']],
  ])('leaves nothing behind when Windows does not %s the task', async (_, how, words) => {
    const made = host(how);
    await expect(made.open()).rejects.toMatchObject(FAILED);
    await settled();
    expect(made.words()).toEqual(words);
    expect(made.started[1]?.stopped).toBe(true);
    expect(readdirSync(made.run)).toEqual([]);
  });

  it('takes the task away when the program never comes, and when it ends at once', async () => {
    const mute = host();
    await mute.open();
    mute.clock.advance(25_000);
    await settled();
    expect(mute.words().at(-1)).toBe('/Delete');

    const gone = host();
    const desk = await gone.open();
    let ended = false;
    desk.stdout.on('end', () => (ended = true)).resume();
    gone.started[1]?.stdout.end();
    await settled();
    expect(gone.words().at(-1)).toBe('/Delete');
    expect(ended).toBe(true);
    gone.clock.advance(60_000);
    await settled();
    expect(gone.words().filter((word) => word === '/Delete')).toHaveLength(1);
  });

  it('does not wait for ever for a program that hangs', async () => {
    const { open, clock, started } = host({ says: 'hangs' });
    const opening = expect(open()).rejects.toMatchObject(FAILED);
    await settled();
    clock.advance(20_000);
    await opening;
    expect(started[0]?.stopped).toBe(true);
  });

  it('says that this host has no program for its screen', async () => {
    const { open, started, run } = host({ placed: false });
    await expect(open()).rejects.toMatchObject({ code: 'computer.unsupported' });
    expect(started).toEqual([]);
    expect(existsSync(run)).toBe(false);
  });
});
