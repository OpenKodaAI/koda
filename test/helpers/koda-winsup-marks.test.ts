import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { run, windows } from './program';
import { ask, askDetached, askFiles, connect, folder, KEEP, SLOW } from './winsup';

/** What the driver of a Windows host asks for on top of the plain protocol (L24b §5.30). */
const MARK = 'koda-0123456789abcdef';
const WAITS = ['ping.exe', '-n', '60', '127.0.0.1'];
const unique = (name: string) => `${name}-${randomBytes(6).toString('hex')}`;

function command(dir: ReturnType<typeof folder>, id: string, argv: string[], more: object = {}) {
  return { dir: dir.there(), id, job: unique(id), argv, cwd: dir.there(), keep: KEEP, ...more };
}
const said = (file: string) => readFileSync(file, 'latin1');
const recorded = (dir: ReturnType<typeof folder>, id: string) => {
  const [pid = 0, created = 0] = said(dir.inside(id + '.pid'))
    .trim()
    .split(' ')
    .map(Number);
  return { pid, created };
};
const lines = (text: string) => text.split('\n');

describe.skipIf(!windows)('koda-winsup with a mark', { timeout: 60_000 }, () => {
  it('begins both outputs of a stream with it, before the program says a word', async () => {
    const dir = folder();
    const argv = ['cmd.exe', '/d', '/c', 'echo', 'out', '&', 'echo', 'bad>&2'];
    const child = connect(['run', '--stream'], command(dir, 's', argv, { mark: MARK }));
    child.send('H0000\n');
    await child.end;
    expect(lines(child.out())[0]).toBe(MARK);
    expect(child.out()).toContain('out');
    const [first, identity] = lines(child.err());
    expect(first).toBe(MARK);
    expect(identity).toMatch(/^\d+ \d{16}$/);
  });

  it('says why nothing started on the error output, so it is no output of a program', async () => {
    const dir = folder();
    const refused = command(dir, 'n', ['no-such-program.exe'], { mark: MARK });
    const child = connect(['run', '--stream'], refused);
    expect(await child.end).toMatchObject({ code: 1, out: '', err: `${MARK} fail not_found\n` });
    // A mark that breaks its line, or that is none, starts nothing.
    for (const mark of ['a\nb', '', 'a b', 7]) {
      const { code, out } = await run('koda-winsup', ['run'], JSON.stringify({ mark }) + '\n');
      expect({ code, out }, String(mark)).toEqual({
        code: 1,
        out: '{"error":"request","code":0}\n',
      });
    }
  });

  it('says the code of a program last, for the shell of the user may change its own', async () => {
    const dir = folder();
    for (const code of [0, 2, 300]) {
      const argv = ['cmd.exe', '/d', '/c', 'exit', code.toString()];
      const child = connect(['run', '--stream'], command(dir, 'e', argv, { mark: MARK }));
      child.send('H0000\n');
      // A program of Linux, as Wine is one, has 8 bits for its code.
      const heard = process.platform === 'win32' ? code : code & 0xff;
      expect((await child.end).code).toBe(heard);
      expect(lines(child.err()).slice(2)).toEqual([`${MARK} end ${code.toString()}`, '']);
    }
  });

  it('writes the code of a terminal into a file', async () => {
    const dir = folder();
    writeFileSync(dir.inside('t.hb'), '');
    const argv = ['cmd.exe', '/d', '/c', 'exit', '3'];
    const child = connect(['run', '--stream'], command(dir, 't', argv, { console: true }));
    await child.end;
    expect(said(dir.inside('t.status'))).toBe('3\n');
  });

  it('follows with the identity first and the code last', async () => {
    const dir = folder();
    await ask(
      ['run'],
      command(dir, 'f', ['cmd.exe', '/d', '/c', 'echo', 'abc', '&', 'exit', '300']),
    );
    const child = connect(['follow'], { dir: dir.there(), id: 'f', out: 1, mark: MARK });
    expect((await child.end).code).toBe(0);
    expect(lines(child.out())[0]).toBe(MARK);
    expect(lines(child.out())[1]).toMatch(/^bc/);
    const { pid, created } = recorded(dir, 'f');
    expect(child.err()).toBe(`${MARK} ${pid} ${created}\n${MARK} end 300\n`);
  });

  it('says that a command is lost when its program is gone and nobody wrote the code', async () => {
    const dir = folder();
    writeFileSync(dir.inside('g.pid'), '999999 1700000000000000\n');
    for (const name of ['g.out', 'g.err']) writeFileSync(dir.inside(name), 'last');
    const child = connect(['follow'], { dir: dir.there(), id: 'g', mark: MARK });
    await child.end;
    expect(child.out()).toContain('last');
    expect(child.err()).toMatch(new RegExp(`${MARK} end lost\\n$`));
  });

  it('starts a command and follows it at once, and leaving does not end it', async () => {
    const dir = folder();
    const request = command(dir, 'd', ['cmd.exe', '/d', '/c', 'echo', 'hello', '&', ...WAITS]);
    const child = connect(['detach', 'run'], { ...request, mark: MARK, follow: true });
    await child.shows('hello');
    const { pid, created } = recorded(dir, 'd');
    expect(child.err()).toContain(`${MARK} ${pid} ${created}\n`);
    child.hangUp();
    await vi.waitFor(async () => {
      expect((await ask(['proc'], { pid })).answer).toEqual({ pid, created });
    }, SLOW);
    // The driver does not know which of the names is the one, and one of somebody else is no help.
    const { answer } = await ask(['kill'], {
      ...{ pid, created, grace: 0 },
      jobs: [unique('other'), request.job],
    });
    expect(answer).toEqual({ killed: true });
    await vi.waitFor(() => expect(said(dir.inside('d.status'))).toBe('137\n'), SLOW);
  });

  it('ends nothing when no job that it was given holds the process', async () => {
    const dir = folder();
    const request = command(dir, 'k', WAITS);
    expect((await askDetached('run', request)).code).toBe(0);
    const child = recorded(dir, 'k');
    const { answer } = await ask(['kill'], { ...child, grace: 0, jobs: [unique('other')] });
    expect(answer).toEqual({ killed: false });
    expect((await ask(['proc'], { pid: child.pid })).answer).toEqual(child);
    await ask(['kill'], { ...child, grace: 0, jobs: [request.job] });
    // The program that waits for it writes this last. Only then can the folder go.
    await vi.waitFor(() => expect(said(dir.inside('k.status'))).toBe('137\n'), SLOW);
  });

  it('reads the request of a terminal from its variable and does not hand it on', async () => {
    const dir = folder();
    const argv = ['cmd.exe', '/d', '/c', 'set', 'KODA_WINSUP_REQUEST', '&', 'more'];
    const request = command(dir, 'v', argv, { keep: [...KEEP, 'KODA_WINSUP_REQUEST'] });
    const child = connect(
      ['run', '--stream'],
      {},
      { KODA_WINSUP_REQUEST: JSON.stringify(request) },
    );
    // `connect` sends its own first line, which is no frame: so that is the end of this program.
    await child.end;
    expect(child.out()).not.toContain('"argv"');
    expect(child.err()).toMatch(/^\d+ \d{16}\n/);
  });
});

describe.skipIf(!windows)('koda-winsup fs for the driver', { timeout: 60_000 }, () => {
  it('lists a folder and says how much room its disk has', async () => {
    const dir = folder();
    mkdirSync(dir.inside('sub'));
    writeFileSync(dir.inside('a "b".txt'.replaceAll('"', "'")), 'four');
    const { answers } = await askFiles(
      { op: 'list', path: dir.there() },
      { op: 'list', path: dir.there('none') },
      { op: 'list', path: dir.there("a 'b'.txt") },
      { op: 'free', path: dir.there() },
      { op: 'list', path: dir.there('sub') },
    );
    const time = expect.closeTo(Date.now(), -6) as number;
    const entries = (answers[0] as { entries: unknown[][] }).entries;
    expect(entries.sort((a, b) => String(a[0]).localeCompare(String(b[0])))).toEqual([
      ["a 'b'.txt", 'file', 4, time],
      ['sub', 'dir', expect.any(Number), time],
    ]);
    expect(answers[1]).toMatchObject({ error: 'not_found' });
    expect(answers[2]).toHaveProperty('error');
    expect((answers[3] as { count: number }).count).toBeGreaterThan(0);
    expect(answers[4]).toEqual({ entries: [] });
  });

  it('names the programs next to their parents', async () => {
    const { out } = await run('koda-winsup', ['ports'], '');
    const { parents } = JSON.parse(out) as { parents: unknown[][] };
    expect(parents).toContainEqual([expect.any(Number), expect.any(Number), 'koda-winsup.exe']);
  });
});
