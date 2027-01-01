import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { text } from 'node:stream/consumers';
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { realClock } from '../../kernel';
import type { HostCommand, HostDriver, HostFence } from '../ports';
import { fakeDriver } from '../posix/testing';
import { createHostBoxes } from './boxes';
import { boxOf, doorOf } from './names';

const namespaces = ['--unshare-all', '--ro-bind', '/', '/', '--proc', '/proc', 'true'];
const able = process.platform === 'linux' && spawnSync('bwrap', namespaces).status === 0;

let t: Awaited<ReturnType<typeof fakeDriver>>;
let driver: HostDriver;
let home: string;
let work: string;
beforeEach(async () => {
  t = await fakeDriver();
  driver = t.driver;
  home = realpathSync(t.host.home);
  work = join(home, 'work');
  mkdirSync(work);
});
afterEach(() => t.close());

const sha256Hex = (content: string) => createHash('sha256').update(content).digest('hex');
const id = () => t.ids.next('prc');
const sh = (script: string): HostCommand => ({
  argv: ['/bin/sh', '-c', script],
  cwd: work,
  env: {},
});
/** What was written in the last second or so may have the time of the command. */
const aMoment = () => new Promise<void>((resolve) => realClock.setTimer(2_000, resolve));
const file = (name: string, content = '') => {
  const path = join(work, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  return path;
};
async function ended(name: string, command: HostCommand) {
  const job = await driver.start(name, command, {});
  const [out, err, end] = await Promise.all([text(job.stdout), text(job.stderr), job.ended]);
  return { out, err, code: end.code };
}

describe.skipIf(process.platform === 'win32')(
  'what a command changed on a host (L09 §5.15)',
  () => {
    const changes = async (script: string, quiet: string[] = []) => {
      const name = id();
      const { code } = await ended(
        name,
        driver.boxes.noted(name, sh(script), { roots: [work], quiet }),
      );
      const files = await driver.boxes.changed(name);
      return {
        code,
        files: files.map(({ path }) => path.slice(work.length + 1)).sort(),
        all: files,
      };
    };

    it('says each file that is new or was written, with its digest', async () => {
      file('old.txt', 'old');
      file('kept.txt', 'kept');
      await aMoment();
      const { code, all } = await changes(
        'echo new > new.txt; echo more >> old.txt; cat kept.txt; exit 3',
      );
      expect(code).toBe(3);
      expect(all.sort((a, b) => (a.path < b.path ? -1 : 1))).toEqual([
        { path: join(work, 'new.txt'), sha256: sha256Hex('new\n') },
        { path: join(work, 'old.txt'), sha256: sha256Hex('oldmore\n') },
      ]);
    });

    it('sees a file whose times were set back, and one that was moved', async () => {
      file('a', 'x');
      const { files } = await changes('echo y > hidden; touch -t 200001010000 hidden; mv a b');
      expect(files).toEqual(['b', 'hidden']);
    });

    it('follows a folder that was moved with files that did not change', async () => {
      file('notes/one/a.md', 'a');
      file('other/b.md', 'b');
      await aMoment();
      expect((await changes('mv notes kept; touch other')).files).toEqual(['kept/one/a.md']);
      expect((await changes('mkdir in; mv kept in/kept; echo x > other/c')).files).toEqual([
        'in/kept/one/a.md',
        'other/c',
      ]);
    });

    it('carries every name, and leaves out what is not asked for', async () => {
      file('cache[1]/deep/old', 'x');
      const { files } = await changes(
        `echo 1 > ' a b '; echo 2 > 'back\\slash'; echo 3 > 'two
lines'; echo 4 > cache[1]/deep/new; mkdir cache[1]/more; echo 5 > cache[1]/more/new`,
        [join(work, 'cache[1]')],
      );
      expect(files).toEqual([' a b ', 'back\\slash', 'two\nlines']);
    });

    it('R5246: carries the same names with a `sha256sum` that writes them as they are', async () => {
      const bin = join(home, 'bin');
      mkdirSync(bin);
      // As on macOS and with BusyBox: GNU marks such a line and writes two signs.
      const plain = `#!/bin/sh
if [ $# -eq 0 ]; then openssl sha256 -r; exit; fi
for f; do printf '%s  %s\\n' "$(openssl sha256 -r < "$f" | cut -c1-64)" "$f"; done
`;
      writeFileSync(join(bin, 'sha256sum'), plain, { mode: 0o755 });
      const plainHost = await fakeDriver({ home, env: { PATH: `${bin}:/usr/bin:/bin` } });
      onTestFinished(() => plainHost.close());
      ({ driver } = plainHost);
      const { files } = await changes(
        `echo 1 > 'back\\slash'; echo 2 > 'two
lines'; echo 3 > "$(printf 'a\\rb')"; echo 4 > plain`,
      );
      expect(files).toEqual(['a\rb', 'back\\slash', 'plain', 'two\nlines']);
    });

    it('refuses to say what it cannot know', async () => {
      mkdirSync(join(work, 'odd'));
      await expect(changes("mkdir 'x\ny'")).rejects.toMatchObject({ code: 'guardrail.scope_race' });
      await expect(driver.boxes.changed(id())).rejects.toMatchObject({
        code: 'guardrail.scope_race',
      });
    });

    it('leaves the environment, the mask and the name of the command as they were', async () => {
      const name = id();
      const plain = await ended(id(), sh('umask; env | grep -c "^k_"; echo "$0"'));
      const noted = await ended(
        name,
        driver.boxes.noted(name, sh('umask; env | grep -c "^k_"; echo "$0"'), { roots: [work] }),
      );
      expect(noted).toEqual(plain);
    });

    it('goes away with the other files of the command', async () => {
      const [mine, crashed, open] = [id(), id(), id()];
      for (const name of [mine, crashed, open])
        await ended(name, driver.boxes.noted(name, sh('true'), { roots: [work] }));
      const run = driver.scratch;
      mkdirSync(doorOf(run, mine));
      mkdirSync(doorOf(run, crashed));
      await driver.discard([mine]);
      expect([existsSync(boxOf(run, mine)), existsSync(doorOf(run, mine))]).toEqual([false, false]);
      await t.open(undefined, { open: [open] });
      expect(readdirSync(run).filter((name) => name.endsWith('.box'))).toEqual([`${open}.box`]);
      expect(readdirSync(join(run, '../d'))).toEqual([]);
    });
  },
);

describe.skipIf(!able)('a confined command on a host (L24b §5.7)', () => {
  const system = ['/usr', '/bin', '/sbin', '/lib', '/lib64', '/etc'];
  const fence = (more: Partial<HostFence> = {}): HostFence => ({
    read: system,
    write: [work],
    denied: [join(home, '.koda')],
    kept: [],
    ...more,
  });

  it('L24b AC 21: runs as a job, a stream and a terminal', async () => {
    const script = `echo in > in; echo out > ${home}/out; [ -t 1 ] && echo tty; cat < in`;
    const { boxes } = driver;
    const one = id();
    const job = await ended(
      one,
      await boxes.confined(one, sh(script), { fence: fence(), way: 'none' }),
    );
    expect(job).toMatchObject({ out: 'in\n', code: 0 });
    expect(existsSync(join(home, 'out'))).toBe(false);
    expect((await boxes.changed(one)).map(({ path }) => path)).toEqual([join(work, 'in')]);

    const two = id();
    const command = await boxes.confined(two, sh(`${script}; read x; echo "$x"`), {
      ...{ fence: fence(), way: 'none', terminal: true },
    });
    const terminal = await driver.terminal(two, command, { cols: 80, rows: 24, term: 'dumb' });
    terminal.stdin.write('hello\r');
    expect((await text(terminal.stdout)).replace(/\r/g, '')).toMatch(
      // The echo of the terminal comes when it comes.
      /tty\n(hello\n)?in\n(hello\n)+$/,
    );
    await terminal.exited;
  });

  it('says that a command wanted the network, and only then', async () => {
    const wanted = async (script: string) => {
      const name = id();
      await ended(
        name,
        await driver.boxes.confined(name, sh(script), { fence: fence(), way: 'none' }),
      );
      return (await driver.boxes.said(name)).blocked;
    };
    expect(await wanted('echo nothing')).toBe(false);
    expect(await wanted("bash -c 'echo > /dev/tcp/192.0.2.1/80'")).toBe(true);
    // A name is looked up first.
    expect(await wanted('getent hosts koda.invalid')).toBe(true);
  });

  it('L09 AC 81: has the network of the host only when it is given', async () => {
    const devices = async (way: 'none' | 'host') => {
      const name = id();
      const command = await driver.boxes.confined(name, sh('cat /proc/net/dev; ls /proc'), {
        ...{ fence: fence(), way },
      });
      return (await ended(name, command)).out;
    };
    expect(await devices('none')).not.toMatch(/eth0|ens|enp|venet|tap/);
    const net = readFileSync('/proc/net/dev', 'utf8').split('\n').length;
    expect((await devices('host')).split('\n').filter((line) => /[|:]/.test(line))).toHaveLength(
      net - 1,
    );
  });

  it('says that no sandbox could be made', async () => {
    const name = id();
    file('a\nb/.git/HEAD');
    const command = await driver.boxes.confined(name, sh('echo ran'), {
      fence: fence(),
      way: 'none',
    });
    expect(await ended(name, command)).toMatchObject({ out: '', code: 125 });
    expect(await driver.boxes.said(name)).toEqual({ refused: true, failed: false, blocked: false });
  });

  it('L09 AC 35: looks at the Git metadata also after a command that was killed', async () => {
    spawnSync('git', ['init', '-q'], { cwd: work });
    const name = id();
    const command = await driver.boxes.confined(
      name,
      sh(
        'mkdir -p sub/.git/objects sub/.git/refs; echo x > sub/.git/HEAD; echo "[alias]" > sub/.git/config; echo up; sleep 60',
      ),
      { fence: fence(), way: 'none' },
    );
    const job = await driver.start(name, command, {});
    await new Promise((resolve) => job.stdout.once('data', resolve));
    job.stdout.resume();
    job.stderr.resume();
    await driver.stop(job.identity, 0);
    await job.ended;
    expect(existsSync(join(work, 'sub/.git/config'))).toBe(true);
    await driver.discard([name]);
    expect(existsSync(join(work, 'sub/.git/config'))).toBe(false);
  });

  it('has no door without the program that leads there', async () => {
    expect(await driver.boxes.relay()).toBe(false);
    await expect(
      driver.boxes.confined(id(), sh('true'), { fence: fence(), way: { door: 3128 } }),
    ).rejects.toMatchObject({ code: 'guardrail.denied' });
  });
});

describe.skipIf(process.platform === 'win32')('the door of a Mac host (L24b §5.7)', () => {
  it('is a port of the host, and stays the same after a cut', async () => {
    const asked: unknown[] = [];
    let closed = 0;
    const boxes = createHostBoxes({
      link: {
        listen: (at) => {
          asked.push(at);
          return Promise.resolve({ port: 4711, close: () => Promise.resolve(void (closed += 1)) });
        },
      },
      files: driver.files,
      script: driver.script,
      newMark: () => 'mark',
      os: 'darwin',
      run: driver.scratch,
      bridge: () => Promise.resolve(undefined),
    });
    expect(await boxes.relay()).toBe(true);
    const door = await boxes.door(id(), 1);
    await door.close();
    await boxes.door(id(), 1, door.at);
    expect([asked, closed]).toEqual([[{ port: 0 }, { port: 4711 }], 1]);
    const { argv } = await boxes.confined(id(), sh('true'), {
      fence: { read: ['/usr'], write: [work], denied: [], kept: [] },
      way: { door: door.at },
    });
    expect(argv).toContain('4711');
  });
});
