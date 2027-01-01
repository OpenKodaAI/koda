import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { tempDir } from '../../kernel/testing';
import type { HostFence } from '../ports';
import { discardJobs } from '../posix/job-scripts';
import { launchBoxed } from './launch';

const { platform } = process;
const bwrap = ['--unshare-all', '--ro-bind', '/', '/', '--proc', '/proc', '--dev', '/dev', 'true'];
const able =
  platform === 'darwin' || (platform === 'linux' && spawnSync('bwrap', bwrap).status === 0);

/** Each test runs two commands: what the first one did must not open anything to the second. */
describe.skipIf(!able)('a denied path below a folder that can be written (L09 §5.9)', () => {
  let dir: ReturnType<typeof tempDir>;
  let home: string;
  let work: string;
  let fence: HostFence;
  let count = 0;
  /** The programs of a small system instead of those of this one. */
  let tools = '';
  /** The folder of the desktop in `~/.koda`, with a slash. */
  let desktop = '';
  beforeEach(() => {
    tools = '';
    desktop = '';
    dir = tempDir('koda-denied-');
    home = realpathSync(dir.path);
    work = join(home, 'work');
    for (const path of [work, join(home, '.koda/run'), join(home, '.koda/runtime')])
      mkdirSync(path, { recursive: true });
    fence = {
      read: [
        ...['/usr', '/bin', '/sbin', '/lib', '/lib64', '/etc', '/opt/homebrew'],
        ...['/System', '/Library', '/private/var/select'],
      ],
      write: [work],
      denied: [join(home, '.koda')],
      kept: [join(home, '.koda/runtime')],
    };
  });
  afterEach(() => dir.cleanup());

  const file = (path: string, text = 'TOKEN') => {
    mkdirSync(dirname(join(home, path)), { recursive: true });
    writeFileSync(join(home, path), text);
  };
  const deny = (...paths: string[]) => {
    fence = { ...fence, denied: [join(home, '.koda'), ...paths.map((path) => join(home, path))] };
  };
  const boxOf = (n: number) => join(home, `.koda/${desktop}run/prc_${n}.box`);
  /** The command line that runs a script as the next command. */
  const next = (script: string) =>
    launchBoxed({
      ...{ os: platform === 'darwin' ? 'darwin' : 'linux', argv: ['/bin/sh', '-c', script] },
      ...{ cwd: work, fence, box: boxOf((count += 1)), way: 'none' },
    }).map((part) => part.replace('PATH=/usr/bin:', `PATH=${tools}/usr/bin:`));
  const run = (script: string) => {
    const [program = '', ...args] = next(script);
    const env = { PATH: process.env['PATH'], HOME: home };
    const done = spawnSync(program, args, { env, encoding: 'utf8', timeout: 20_000 });
    return done.status === 125 ? 'refused' : done.stdout;
  };

  it('R5345: a denied folder stays closed after a command tried to move its parent', () => {
    file('work/conf/deep/secrets/key');
    deny('work/conf/deep/secrets');
    expect(run('cat conf/deep/secrets/key || echo closed')).toBe('closed\n');
    expect(run('mv conf moved || mv conf/deep moved || echo held')).toBe('held\n');
    expect(run('mv /proc/self/fd/3/conf moved 3< . || echo held')).toBe('held\n');
    expect(run('cat moved/deep/secrets/key moved/secrets/key || echo closed')).toBe('closed\n');
    expect(run('echo x > conf/beside && cat conf/beside')).toBe('x\n');
  });

  it('R5345: a denied file stays closed after a command tried to move its parent', () => {
    file('work/conf/key');
    deny('work/conf/key');
    expect(run('mv conf moved || echo held')).toBe('held\n');
    expect(run('cat moved/key || echo closed')).not.toContain('TOKEN');
  });

  it.for(['this system', 'BusyBox'])(
    'R5345: a denied file is closed under its other names, and only that one (%s)',
    (of, ctx) => {
      if (of === 'BusyBox') {
        if (!existsSync('/usr/bin/busybox')) return ctx.skip();
        mkdirSync(join(home, 'small'));
        for (const name of ['find', 'ls', 'awk', 'sed', 'sort', 'readlink', 'head'])
          symlinkSync('/usr/bin/busybox', join(home, 'small', name));
        tools = `${join(home, 'small')}:`;
      }
      file('work/conf/key');
      file('work/conf/secrets/key');
      file('keys [1]*/deep/key');
      file('work/plain', 'mine\n');
      file('.koda/runtime/node', 'node\n');
      const names = [
        ['work/conf/key', 'work/one'],
        ['work/conf/secrets/key', 'work/sub/ two  names'],
        ['keys [1]*/deep/key', 'work/sub/outside'],
        ['work/plain', 'work/sub/plain'],
        ['.koda/runtime/node', 'work/sub/node'],
      ];
      mkdirSync(join(work, 'sub'));
      for (const [from = '', to = ''] of names) linkSync(join(home, from), join(home, to));
      deny('work/conf/key', 'work/conf/secrets', 'keys [1]*');
      expect(run('cat one sub/\\ two* sub/outside; cat sub/plain sub/node')).toBe('mine\nnode\n');
      run('echo x > one; echo x > sub/outside; mv sub moved');
      expect(readFileSync(join(home, 'keys [1]*/deep/key'), 'utf8')).toBe('TOKEN');
      expect(run('cat one */outside */\\ two*')).toBe('');
    },
  );

  it('R5345: a second name that takes two lines stops the start', () => {
    file('work/conf/key');
    linkSync(join(work, 'conf/key'), join(work, 'a\nb'));
    expect(run('echo ran')).toBe('ran\n');
    deny('work/conf/key');
    expect(run('echo ran')).toBe('refused');
  });

  it('R5345: a denied file whose own name takes two lines is closed under its other name', () => {
    file('keys/a\nb');
    linkSync(join(home, 'keys/a\nb'), join(work, 'alias'));
    deny('keys');
    expect(run('cat alias || echo closed')).not.toContain('TOKEN');
  });

  it('R5345: the folder of a denied path that is not there yet cannot be moved', () => {
    mkdirSync(join(work, 'conf'));
    deny('work/conf/later/secrets');
    expect(run('mv conf moved || echo held; echo x > conf/a; cat conf/a')).toBe('held\nx\n');
    // Another program makes it between two commands.
    file('work/conf/later/secrets/key');
    expect(run('mv conf/later moved || echo held')).toBe('held\n');
    expect(run('cat moved/secrets/key conf/later/secrets/key || echo closed')).toBe('closed\n');
  });

  describe.skipIf(platform !== 'linux')('R5617: a denied path that is not there yet', () => {
    const env = () => ({ PATH: process.env['PATH'], HOME: home });
    /** A command that waits. It says that it runs, and what it does when it may go on. */
    async function during(id: string, script: string) {
      const wait = `touch began${id}; while [ ! -e go${id} ]; do sleep 0.05; done; ${script}`;
      const [program = '', ...args] = next(wait);
      const child = spawn(program, args, { env: env(), stdio: ['ignore', 'pipe', 'ignore'] });
      const said: Buffer[] = [];
      child.stdout.on('data', (chunk: Buffer) => said.push(chunk));
      const ended = new Promise((resolve) => child.once('close', resolve));
      await expect.poll(() => existsSync(join(work, `began${id}`)), { timeout: 15_000 }).toBe(true);
      return async () => {
        writeFileSync(join(work, `go${id}`), '');
        await ended;
        return Buffer.concat(said).toString();
      };
    }

    it('stays where a person makes it while a command runs, and no command reads it', async () => {
      mkdirSync(join(work, 'app'));
      deny('work/app/.env');
      const end = await during('1', 'cat app/.env; echo end');
      writeFileSync(join(work, 'app/.env'), 'TOKEN');
      expect(await end()).toBe('end\n');
      expect(readdirSync(join(work, 'app'))).toEqual(['.env']);
      expect(readFileSync(join(work, 'app/.env'), 'utf8')).toBe('TOKEN');
      expect(run('cat app/.env app/.koda-*/*; echo end')).toBe('end\n');
    });

    it('is not for the command to make, and nothing is left of it', () => {
      deny('work/.env', 'work/.config/gh', 'work/.docker/config.json', 'work/other/key');
      const make = 'echo x > .env; mv .env a; rm .env; mkdir -p .config/gh/x; mv .config b';
      expect(run(`${make}; echo x > .docker/config.json; cat .env; ls -A .config/gh`)).toBe('');
      expect(readdirSync(work)).toEqual([]);
      // What a program keeps beside it stays, and a folder of the project is for the command to make.
      expect(run('echo y > .config/tool; mkdir other && cat .config/tool')).toBe('y\n');
      expect(readdirSync(work).sort()).toEqual(['.config', 'other']);
      expect(readdirSync(join(work, '.config'))).toEqual(['tool']);
    });

    it('is closed until the last of two commands has ended', async () => {
      deny('work/.aws', 'work/.env');
      const first = await during('1', 'echo one');
      const second = await during('2', 'echo x > .env; ls -A .aws; echo two');
      expect(await first()).toBe('one\n');
      expect(existsSync(join(work, '.env'))).toBe(true);
      expect(await second()).toBe('two\n');
      expect(existsSync(join(work, '.env')) || existsSync(join(work, '.aws'))).toBe(false);
    });

    it('is taken away for a command that somebody killed, and a file of a person never is', async () => {
      deny('work/.env', 'work/.netrc', 'work/.npmrc');
      writeFileSync(join(work, '.npmrc'), '');
      const [program = '', ...args] = next('touch began; sleep 60');
      const child = spawn(program, args, { env: env(), stdio: 'ignore', detached: true });
      const ended = new Promise((resolve) => child.once('exit', resolve));
      await expect.poll(() => existsSync(join(work, 'began')), { timeout: 15_000 }).toBe(true);
      process.kill(-child.pid!, 'SIGKILL');
      await ended;
      expect(existsSync(join(work, '.env'))).toBe(true);
      writeFileSync(join(work, '.netrc'), 'mine');
      const clear = discardJobs({ os: 'linux', path: null, run: join(home, '.koda/run') }, [
        `prc_${count}`,
      ]);
      spawnSync('/bin/sh', { input: clear, env: env() });
      expect(readdirSync(work).sort()).toEqual(['.netrc', '.npmrc', 'began']);
      expect(readFileSync(join(work, '.netrc'), 'utf8')).toBe('mine');
    });
  });

  it('R5345: a denied path stays closed when another program moves its folder meanwhile', () => {
    file('work/conf/secrets/key');
    deny('work/conf/secrets');
    const box = `${home}/.koda/run/prc_${count + 1}.box`;
    const [program = '', ...args] = launchBoxed({
      ...{ os: platform === 'darwin' ? 'darwin' : 'linux', cwd: work, fence, box, way: 'none' },
      argv: [
        '/bin/sh',
        '-c',
        'touch began; while [ ! -d moved ]; do sleep 0.1; done; cat moved/secrets/key || echo closed',
      ],
    });
    count += 1;
    const script = `"$@" & while [ ! -e "$W/began" ]; do sleep 0.1; done; mv "$W/conf" "$W/moved"; wait`;
    const { stdout } = spawnSync('/bin/sh', ['-c', script, 'host', program, ...args], {
      env: { PATH: process.env['PATH'], HOME: home, W: work },
      encoding: 'utf8',
      timeout: 20_000,
    });
    if (platform === 'linux') expect(stdout).toBe('closed\n');
    renameSync(join(work, 'moved'), join(work, 'conf'));
    expect(run('cat conf/secrets/key || echo closed')).toBe('closed\n');
  });

  it('R5346: a link on the way to a denied path leads where it led', () => {
    file('work/real/secrets/key');
    mkdirSync(join(work, 'up'));
    symlinkSync('../real', join(work, 'up/conf'));
    // The host tells where the entry leads, as long as the link is there.
    deny('work/up/conf/secrets', 'work/real/secrets');
    expect(run('mv real moved || mv up moved || echo held')).toBe('held\n');
    run('rm up/conf; mkdir up/conf; echo mine > up/conf/file');
    expect(readlinkSync(join(work, 'up/conf'))).toBe('../real');
    // What the command made is kept beside it.
    const aside = readdirSync(join(work, 'up')).filter((name) => name.startsWith('.koda-'));
    if (platform === 'linux') expect(aside).toHaveLength(1);
    expect(run('cat real/secrets/key || echo closed')).toBe('closed\n');
  });

  /** `app/.env` leads to `shared/env`, and only the link is on the list. */
  const linked = () => {
    file('work/shared/env');
    mkdirSync(join(work, 'app'));
    symlinkSync('../shared/env', join(work, 'app/.env'));
    deny('work/app/.env');
  };
  const entry = () => join(work, 'app/.env');
  const aside = () => readdirSync(join(work, 'app')).filter((name) => name.startsWith('.koda-'));
  /** The notes of a command that is still there. */
  const notes = (box: string, text: string) => {
    mkdirSync(box, { recursive: true });
    writeFileSync(join(box, 'ways'), text);
  };

  it('R5440: a denied link closes where it leads now, whatever the last look found', () => {
    linked();
    expect(run('cat shared/env || echo closed')).toBe('closed\n');
  });

  it.skipIf(platform !== 'linux')(
    'R5440: a second command cannot read what a link led to while the first one keeps it away',
    async () => {
      linked();
      const [program = '', ...args] = next(
        'touch began; while [ ! -e stop ]; do rm -f app/.env; : > app/.env; done',
      );
      const env = { PATH: process.env['PATH'], HOME: home };
      const first = spawn(program, args, { env, stdio: 'ignore' });
      const ended = new Promise((resolve) => first.once('exit', resolve));
      try {
        await expect.poll(() => existsSync(join(work, 'began')), { timeout: 15_000 }).toBe(true);
        await expect.poll(() => lstatSync(entry(), { throwIfNoEntry: false })?.isFile()).toBe(true);
        for (let n = 0; n < 10; n += 1)
          expect(run('cat shared/env || echo closed')).toBe('closed\n');
      } finally {
        writeFileSync(join(work, 'stop'), '');
        await ended;
      }
      expect(readlinkSync(entry())).toBe('../shared/env');
    },
    60_000,
  );

  it.for(['this', 'another'])(
    'R5440: the notes of a command of %s desktop close what the link led to',
    (whose) => {
      desktop = 'n/one/';
      mkdirSync(join(home, '.koda/n/one/run'), { recursive: true });
      linked();
      const box = join(home, `.koda/n/${whose === 'this' ? 'one' : 'two'}/run/prc_0.box`);
      notes(box, `L ${entry()}\nT ../shared/env\n`);
      rmSync(entry());
      expect(run('cat shared/env || echo closed')).toBe('closed\n');
      // It could be the last one that ends, so it holds the link as well.
      expect(readlinkSync(entry())).toBe('../shared/env');
      expect(aside()).toEqual([]);
      // And a file in that place is put aside, not the link.
      rmSync(entry());
      writeFileSync(entry(), 'mine');
      expect(run('sleep 2; cat shared/env || echo closed')).toBe('closed\n');
      expect(readlinkSync(entry())).toBe('../shared/env');
      expect(aside()).toHaveLength(1);
    },
  );

  it('R5440: links that lead on, and another target since then, are closed too', () => {
    file('work/one/secrets/key');
    file('work/two/secrets/key');
    symlinkSync('two', join(work, 'conf'));
    deny('work/up/conf/secrets');
    mkdirSync(join(work, 'up/conf'), { recursive: true });
    // The first link is away, and the second one leads elsewhere now.
    notes(boxOf(0), `L ${work}/up/conf\nT ../conf\nL ${work}/conf\nT one\n`);
    expect(run('cat one/secrets/key || echo closed')).toBe('closed\n');
    // The oldest note is made again, and the place of today was closed as well.
    expect(readlinkSync(join(work, 'conf'))).toBe('one');
    rmSync(join(work, 'conf'));
    symlinkSync('two', join(work, 'conf'));
    expect(run('cat two/secrets/key || echo closed')).toBe('closed\n');
  });

  it('R5440: the notes about a path that is not on the list close nothing', () => {
    linked();
    notes(boxOf(0), `L ${entry()}\nT ../shared/env\n`);
    fence = { ...fence, denied: [join(home, '.koda')] };
    expect(run('cat shared/env')).toBe('TOKEN');
  });

  it('R5440: the notes stay until the link is back, and then a person can change it', () => {
    linked();
    // Nothing can be put aside in the folder, so what the command left stays there.
    mkdirSync(join(home, 'small'));
    writeFileSync(join(home, 'small/mktemp'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    tools = `${join(home, 'small')}:`;
    if (platform === 'linux') run('rm app/.env; : > app/.env');
    else {
      notes(boxOf((count += 1)), `L ${entry()}\nT ../shared/env\n`);
      rmSync(entry());
      writeFileSync(entry(), '');
    }
    const first = boxOf(count);
    expect(lstatSync(entry()).isFile()).toBe(true);
    expect(existsSync(join(first, 'ways'))).toBe(true);
    tools = '';
    expect(run('cat shared/env || echo closed')).toBe('closed\n');
    expect(readlinkSync(entry())).toBe('../shared/env');
    expect(existsSync(join(boxOf(count), 'ways'))).toBe(false);
    rmSync(first, { recursive: true });
    file('work/other');
    rmSync(entry());
    symlinkSync('../other', entry());
    expect(run('cat other || cat shared/env')).toBe('TOKEN');
  });

  it('R5440: a command that closes the folder of a link gets it back all the same', () => {
    linked();
    run('rm app/.env; : > app/.env; chmod 500 app');
    expect(readlinkSync(entry())).toBe('../shared/env');
  });

  it('R5440: no command can write the notes', () => {
    linked();
    fence = { ...fence, write: [work, join(home, '.koda')] };
    const script = `for f in ${home}/.koda/run/prc_0.box/ways ${home}/.koda/run/x; do
      echo x 2> /dev/null > "$f" || echo closed; done; rm -rf ${home}/.koda/run 2> /dev/null; ls -A ${home}/.koda`;
    notes(boxOf(0), 'L /a\nT b\n');
    expect(run(script)).toMatch(/^closed\nclosed\n/);
    expect(readFileSync(join(boxOf(0), 'ways'), 'utf8')).toBe('L /a\nT b\n');
  });
});
