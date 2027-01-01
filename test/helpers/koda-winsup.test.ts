import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { BATCH_LINES } from '../fake-windows/batch-lines';
import { run, windows } from './program';
import { ask, askDetached, connect, folder, frame, KEEP, SLOW } from './winsup';

/** Jobs and pipes have one name for the whole host. */
const unique = (name: string) => `${name}-${randomBytes(6).toString('hex')}`;
const native = process.platform === 'win32';
const WAITS = ['ping.exe', '-n', '60', '127.0.0.1'];

function command(dir: ReturnType<typeof folder>, id: string, argv: string[], more: object = {}) {
  return { dir: dir.there(), id, job: unique(id), argv, cwd: dir.there(), keep: KEEP, ...more };
}

const said = (file: string) => readFileSync(file, 'latin1');
/** `<pid> <created>` as the file and the first line of a stream have it. */
const identity = (line: string) => {
  const [pid = 0, created = 0] = line.trim().split(' ').map(Number);
  return { pid, created };
};

describe.skipIf(!windows)('koda-winsup', { timeout: 60_000 }, () => {
  it('starts a program in a job when it checks itself', async () => {
    const { code, out } = await run('koda-winsup', ['selftest'], '');
    expect(code).toBe(0);
    expect(JSON.parse(out)).toEqual({ helper: 'koda-winsup', protocol: 1, pty: true });
  });

  it('refuses what is no request', async () => {
    for (const text of ['', '{', '[]\n', '{"id":1}\n'])
      expect((await run('koda-winsup', ['run'], text)).code, text).toBe(1);
    expect((await run('koda-winsup', ['other'], '{}\n')).code).toBe(2);
    expect((await run('koda-winsup', [], '')).code).toBe(2);
  });

  describe('run', () => {
    it('keeps the output, the identity and the code of a command', async () => {
      const dir = folder();
      writeFileSync(dir.inside('a.in'), 'one\r\n');
      const argv = ['cmd.exe', '/d', '/c', 'more', '&', 'echo', 'bad', '1>&2', '&', 'exit', '300'];
      expect(await ask(['run'], command(dir, 'a', argv))).toMatchObject({ code: 0, out: '' });
      expect(said(dir.inside('a.out'))).toContain('one');
      expect(said(dir.inside('a.err'))).toContain('bad');
      expect(said(dir.inside('a.status'))).toBe('300\n');
      expect(said(dir.inside('a.pid'))).toMatch(/^\d+ \d{16}\n$/);
    });

    it('gives a program only the variables that it is given', async () => {
      const dir = folder();
      const request = command(dir, 'env', ['cmd.exe', '/d', '/c', 'set'], {
        env: ['GIVEN=a b', 'path2=ç'],
        keep: [...KEEP, 'KODA_TEST_KEPT', 'KODA_TEST_ABSENT'],
      });
      await ask(['run'], request, { KODA_TEST_KEPT: 'yes', KODA_TEST_SECRET: 'no' });
      const out = said(dir.inside('env.out'));
      expect(out).toContain('GIVEN=a b');
      expect(out).toContain('KODA_TEST_KEPT=yes');
      expect(out).not.toContain('KODA_TEST_SECRET');
      expect(out).not.toContain('KODA_TEST_ABSENT');
    });

    it('refuses a name twice, two values of a variable, and a program that is not there', async () => {
      const dir = folder();
      const argv = ['cmd.exe', '/d', '/c', 'exit', '0'];
      const first = command(dir, 'same', argv);
      await ask(['run'], first);
      expect((await ask(['run'], first)).answer).toMatchObject({ error: 'exists' });
      expect((await ask(['run'], command(dir, 'x', argv, { env: ['A=1', 'a=2'] }))).code).toBe(1);
      expect((await ask(['run'], command(dir, 'y', ['no-such-program.exe']))).answer).toMatchObject(
        {
          error: 'not_found',
        },
      );
      // A relative path would mean another file in each folder.
      expect((await ask(['run'], command(dir, 'z', ['.\\cmd.exe']))).code).toBe(1);
      expect(existsSync(dir.inside('y.pid'))).toBe(false);
    });

    it('gives a batch file its arguments as they are', async () => {
      const dir = folder('with space');
      writeFileSync(
        dir.inside('show it.cmd'),
        '@echo off\r\nsetlocal disabledelayedexpansion\r\necho [%1]\r\n',
      );
      const shown = async (id: string, text: string) => {
        await ask(['run'], command(dir, id, [dir.there('show it.cmd'), text]));
        return said(dir.inside(`${id}.out`)).trim();
      };
      expect(await shown('b', 'x^y & echo broken')).toBe('["x^y & echo broken"]');
      expect(await shown('c', '!x! ^')).toBe('["!x! ^"]');
      // A line break would begin another command.
      const broken = command(dir, 'd', [dir.there('show it.cmd'), 'a\r\necho b']);
      expect((await ask(['run'], broken)).code).toBe(1);
    });

    it('R5351: writes each argument of a batch file in quotes', async () => {
      const dir = folder('with space');
      writeFileSync(dir.inside('line.cmd'), '@echo off\r\necho [%*]\r\n');
      for (const [i, [arg, text]] of BATCH_LINES.entries()) {
        // Wine looks for variables a second time in what `%*` stands for. Windows does not.
        if (arg.includes('%') && !native) continue;
        await ask(['run'], command(dir, `l${i}`, [dir.there('line.cmd'), arg]));
        const read = text.replaceAll('%%cd:~,%', '%');
        expect(said(dir.inside(`l${i}.out`)).trim()).toBe(`[${read}]`);
      }
    });

    it.skipIf(!native)('passes every argument through', async () => {
      const dir = folder();
      const args = ['', 'a b', 'c"d', 'e\\', 'f\\\\"g h\\', '%PATH%', '^&|<>', 'ção', '*', "'"];
      const show = 'process.stdout.write(JSON.stringify(process.argv.slice(1)))';
      await ask(['run'], command(dir, 'args', [process.execPath, '-e', show, '--', ...args]));
      expect(JSON.parse(readFileSync(dir.inside('args.out'), 'utf8'))).toEqual(args);
    });

    it('follows the output from where the desktop stopped', async () => {
      const dir = folder();
      await ask(['run'], command(dir, 'f', ['cmd.exe', '/d', '/c', 'echo', '0123456789']));
      const request = { dir: dir.there(), id: 'f' };
      expect((await run('koda-winsup', ['follow'], JSON.stringify(request) + '\n')).out).toBe(
        '0123456789\r\n',
      );
      const rest = await run(
        'koda-winsup',
        ['follow'],
        JSON.stringify({ ...request, out: 6 }) + '\n',
      );
      expect(rest).toMatchObject({ code: 0, out: '6789\r\n' });
    });
  });

  describe('detach', () => {
    it('leaves a command running, and kill ends it with what it started', async () => {
      const dir = folder();
      const request = command(dir, 'd', ['cmd.exe', '/d', '/c', ...WAITS]);
      const { code, answer } = await askDetached('run', request);
      expect(code).toBe(0);
      const child = identity(said(dir.inside('d.pid')));
      expect(answer).toEqual({
        ...child,
        supervisor: expect.any(Number),
        via: expect.stringMatching(/^(wmi|breakaway)$/),
      });
      expect((await ask(['proc'], { pid: child.pid })).answer).toEqual(child);

      const other = { ...child, created: child.created + 1, job: unique('none') };
      expect((await ask(['kill'], other)).answer).toEqual({ killed: false });
      expect((await ask(['proc'], { pid: child.pid })).answer).toEqual(child);

      expect((await ask(['kill'], { ...child, job: request.job })).answer).toEqual({
        killed: true,
      });
      await vi.waitFor(() => expect(existsSync(dir.inside('d.status'))).toBe(true), SLOW);
      expect((await ask(['proc'], { pid: child.pid })).answer).toEqual({
        pid: null,
        created: null,
      });
    });

    it('passes on why a program did not start', async () => {
      const dir = folder();
      const { code, answer } = await askDetached('run', command(dir, 'n', ['no-such-program.exe']));
      expect({ code, answer }).toEqual({ code: 1, answer: { error: 'not_found', code: 2 } });
    });
  });

  describe('run --stream', () => {
    const stream = (dir: ReturnType<typeof folder>, argv: string[]) =>
      connect(['run', '--stream'], command(dir, 's', argv));
    const beat = 'H0000\n';

    it('says who runs, passes frames as input and ends with the code of the program', async () => {
      const dir = folder();
      const child = stream(dir, ['cmd.exe', '/d', '/c', 'more', '&', 'exit', '4']);
      child.send(beat + frame('from the desktop\r\n') + 'C0000\n');
      expect(await child.end).toMatchObject({ code: 4 });
      expect(child.out()).toContain('from the desktop');
      expect(child.err()).toMatch(/^\d+ \d{16}\n/);
    });

    it('ends the program when the connection ends or a line is no frame', async () => {
      const dir = folder();
      for (const last of ['hang up', 'K0000\n', 'nonsense\n']) {
        const child = stream(dir, WAITS);
        child.send(beat);
        await vi.waitFor(() => expect(child.err()).toContain('\n'), SLOW);
        if (last === 'hang up') child.hangUp();
        else child.send(last);
        await child.end;
        const { pid } = identity(child.err());
        expect((await ask(['proc'], { pid })).answer, last).toEqual({ pid: null, created: null });
      }
    });
  });

  describe('detach pty', () => {
    /** Wine gives a program of a new console no standard streams, so the test names the console. */
    const SHELL = ['cmd.exe', '/d', '/c', 'cmd.exe', '/d', '<CONIN$', '>CONOUT$'];

    it('keeps a terminal and its last output for the next connection', async () => {
      const dir = folder();
      const pipe = unique('t');
      const request = command(dir, 't', SHELL, { pipe, cols: 80, rows: 24, env: ['WHO=me'] });
      expect((await askDetached('pty', request)).code).toBe(0);

      const first = connect(['attach'], { pipe });
      await first.shows('>');
      first.send(frame('echo it is %WHO%\r'));
      await first.shows('it is me');
      first.hangUp();
      expect((await first.end).code).toBe(0);

      const second = connect(['attach'], { pipe });
      await second.shows('it is me');
      second.send('S00100,00030\n' + frame('mode con\r'));
      // The console of wine does not say its size.
      await second.shows(native ? '100' : 'mode con');

      // The newest connection gets the terminal.
      const third = connect(['attach'], { pipe });
      await third.shows('it is me');
      await second.end;

      third.send(frame('exit 5\r'));
      await third.end;
      await vi.waitFor(() => expect(said(dir.inside('t.status'))).toBe('5\n'), SLOW);
      expect((await ask(['attach'], { pipe })).answer).toMatchObject({ error: 'not_found' });
    });

    it('lets a connection go that sends something else', async () => {
      const dir = folder();
      const pipe = unique('u');
      const request = command(dir, 'u', SHELL, { pipe, cols: 80, rows: 24 });
      expect((await askDetached('pty', request)).code).toBe(0);
      for (const bad of ['S00000,00030\n', 'nonsense\n', 'C0000\n']) {
        const child = connect(['attach'], { pipe });
        await child.shows('>');
        child.send(bad);
        await child.end;
      }
      const child = identity(said(dir.inside('u.pid')));
      expect((await ask(['proc'], { pid: child.pid })).answer).toEqual(child);
      expect((await ask(['kill'], { ...child, job: request.job })).answer).toEqual({
        killed: true,
      });
      // The program that waits for it writes this last. Only then can the folder go.
      await vi.waitFor(() => expect(existsSync(dir.inside('u.status'))).toBe(true), SLOW);
    });
  });
});
