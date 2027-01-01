import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:net';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { tempDir } from '../../kernel/testing';
import type { HostFence } from '../ports';
import { launchBoxed, type Launch } from './launch';

const linux = process.platform === 'linux';
const mac = process.platform === 'darwin';
const bwrap = ['--unshare-all', '--ro-bind', '/', '/', '--proc', '/proc', '--dev', '/dev', 'true'];
const able = mac || (linux && spawnSync('bwrap', bwrap).status === 0);

/** The confined commands of a host, on this computer: the host is a folder of its own. */
describe.skipIf(!able)('a command in the sandbox of a host (L24b §5.7)', () => {
  let dir: ReturnType<typeof tempDir>;
  let home: string;
  let work: string;
  let fence: HostFence;
  let box: string;
  beforeEach(() => {
    dir = tempDir('koda-fence-');
    home = realpathSync(dir.path);
    work = join(home, 'work');
    box = join(home, '.koda/run/prc_1.box');
    for (const path of [work, dirname(box), join(home, '.ssh'), join(home, '.koda/bin')])
      mkdirSync(path, { recursive: true });
    fence = {
      read: [
        ...['/usr', '/bin', '/sbin', '/lib', '/lib64', '/etc', '/opt/homebrew'],
        ...['/System', '/Library', '/Applications', '/private/var/select'],
      ],
      write: [work],
      denied: [join(home, '.koda'), join(home, '.ssh')],
      kept: [join(home, '.koda/bin')],
    };
  });
  afterEach(() => dir.cleanup());

  const file = (path: string, text = '') => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    return path;
  };
  const git = (...args: string[]) => execFileSync('git', args, { cwd: work, stdio: 'pipe' });
  let count = 0;
  const launched = (script: string, more: Partial<HostFence>, cwd: string, way: Launch['way']) => {
    box = join(home, `.koda/run/prc_${(count += 1)}.box`);
    const [program = '', ...args] = launchBoxed({
      ...{ os: mac ? 'darwin' : 'linux', argv: ['/bin/sh', '-c', script] },
      ...{ cwd, fence: { ...fence, ...more }, box, way },
    });
    const env = { PATH: process.env['PATH'], HOME: home };
    return { program, args, options: { env, encoding: 'utf8', timeout: 20_000 } as const };
  };
  const run = (script: string, more: Partial<HostFence> = {}, cwd = work) => {
    const { program, args, options } = launched(script, more, cwd, 'none');
    const { status, stdout, stderr } = spawnSync(program, args, options);
    return { code: status, out: stdout, err: stderr };
  };
  /** Without holding up the servers of the test. */
  const later = async (script: string, way: Launch['way']) => {
    const { program, args, options } = launched(script, {}, work, way);
    const { stdout } = await promisify(execFile)(program, args, options);
    return { out: stdout };
  };
  const quarantined = (folder: string) =>
    readdirSync(folder).filter((name) => name.startsWith('.koda-quarantine-')).length;

  it('gives the streams and the code of the command', () => {
    expect(run('echo out; echo err >&2; umask; exit 7')).toEqual({
      code: 7,
      out: 'out\n0022\n',
      err: 'err\n',
    });
    expect(existsSync(join(box, 'before'))).toBe(false);
  });

  it('R5249: leaves nothing that watches once its folder is gone', async () => {
    const { program, args, options } = launched('sleep 30', {}, work, 'none');
    const shell = spawn(program, args, { env: options.env, stdio: 'ignore' });
    const watching = () =>
      execFileSync('ps', ['-A', '-o', 'args='], { encoding: 'utf8' }).includes(box);
    await expect.poll(() => existsSync(join(box, 'before')), { timeout: 10_000 }).toBe(true);
    await expect.poll(watching).toBe(true);
    // What the launch would have ended itself. It can write there until it notices.
    shell.kill('SIGKILL');
    rmSync(box, { recursive: true, maxRetries: 10 });
    await expect.poll(watching, { timeout: 10_000, interval: 200 }).toBe(false);
  }, 60_000);

  it('L24b AC 21: writes inside its folders and nowhere else', () => {
    file(join(home, 'other/secret'), 'mine');
    const script = `echo a > in; echo b > ${home}/out; echo c > /etc/koda-x; echo d > /koda-y;
cat ${home}/other/secret; ls -A ${home}; ls -A /`;
    const { out } = run(script);
    expect(readFileSync(join(work, 'in'), 'utf8')).toBe('a\n');
    expect(existsSync(join(home, 'out'))).toBe(false);
    expect(existsSync('/etc/koda-x')).toBe(false);
    expect(out).not.toContain('mine');
    expect(out.split('\n')).not.toContain('other');
    // A Mac shows the names in its first folder, and nothing below them.
    if (linux) expect(out.split('\n')).not.toContain('home');
  });

  it.skipIf(!linux)('L24b AC 21: has no network and sees no process of the host', () => {
    const { out } = run('cat /proc/net/dev | grep -c :; ls /proc | grep -c "^[0-9]"');
    const [devices, processes] = out.split('\n').map(Number);
    expect(devices).toBe(1);
    expect(processes).toBeLessThan(8);
  });

  it('L09 AC 81: keeps the files of Koda closed when the whole home can be read', () => {
    file(join(home, '.koda/n/cli/token'), 'secret');
    file(join(home, '.koda/bin/tool'), 'tool');
    file(join(home, '.ssh/id'), 'key');
    const { out, code } = run(
      `cat ${home}/.koda/bin/tool; ls -A ${home}/.koda ${home}/.ssh; echo x > ${home}/.koda/bin/tool; echo x > ${home}/.ssh/id; echo x > ${home}/new; exit 3`,
      { read: [...fence.read, home] },
    );
    expect(code).toBe(3);
    if (linux) expect(out).toBe(`tool${home}/.koda:\nbin\n\n${home}/.ssh:\n`);
    expect(out).toMatch(/^tool/);
    expect(out.split('\n')).not.toContain('n');
    expect(readFileSync(join(home, '.koda/bin/tool'), 'utf8')).toBe('tool');
    expect(existsSync(join(home, 'new'))).toBe(false);
  });

  it('closes a denied path below a folder that can be written', () => {
    file(join(work, 'keys/a'), 'key');
    file(join(work, '.env'), 'secret');
    const denied = [...fence.denied, join(work, 'keys'), join(work, '.env'), join(work, 'later')];
    const { out, code } = run(
      'cat .env; ls keys; echo x > .env; echo x > keys/a; echo x > later; mv keys k2; cat k2/a; cat later; true',
      { denied },
    );
    expect(code).toBe(0);
    expect(out).not.toContain('secret');
    expect(out).not.toContain('key\n');
    expect(readFileSync(join(work, '.env'), 'utf8')).toBe('secret');
    expect(readFileSync(join(work, 'keys/a'), 'utf8')).toBe('key');
    expect(out).not.toContain('x\n');
    expect(existsSync(join(work, 'later'))).toBe(false);
  });

  describe('L09 AC 35: what Git reads its commands from', () => {
    it('cannot be changed, moved away or reached by another name', () => {
      git('init', '-q');
      git('init', '-q', 'deep/old');
      linkSync(join(work, '.git/config'), join(work, 'alias'));
      const before = readFileSync(join(work, '.git/config'), 'utf8');
      const { out } = run(
        [
          'echo x >> .git/config',
          'echo x >> alias',
          'echo x > .git/hooks/pre-commit',
          'mv .git/hooks .git/h2 && echo moved',
          'mv .git g2 && echo moved',
          'mv deep d2 && echo moved',
          'rm -rf .git/config deep/old/.git; ls deep/old/.git',
          'echo hello > a && git add a && git -c user.name=a -c user.email=a@b.c commit -qm hello && git log --format=%s',
        ].join('\n'),
      );
      expect(out).not.toContain('moved');
      expect(out).toContain('hello\n');
      expect(readFileSync(join(work, '.git/config'), 'utf8')).toBe(before);
      expect(existsSync(join(work, '.git/hooks/pre-commit'))).toBe(false);
      expect(existsSync(join(work, 'deep/old/.git/config'))).toBe(true);
    });

    it('lets a commit through', () => {
      git('init', '-q');
      const { out, err } = run(
        'echo hello > a && git add a && git -c user.name=a -c user.email=a@b.c commit -qm first && git log --format=%s',
      );
      expect([out, err]).toEqual(['first\n', '']);
    });

    it('is put aside when a command made it, unless Git makes it so by itself', () => {
      const { code } = run(
        [
          'mkdir -p sub/.git/hooks clone/.git/hooks real',
          'printf "[core]\\n\\tfsMonitor = unexpected\\n" > sub/.git/config',
          'echo unexpected > sub/.git/hooks/pre-commit',
          'printf "[filter \\"x\\"]\\n" > sub/.git/config.worktree',
          'echo ../unsafe > sub/.git/commondir',
          'echo keep > sub/README',
          'printf "[core]\\n\\tbare = false\\n[remote \\"origin\\"]\\n\\turl = /tmp/local\\n" > clone/.git/config',
          'echo sample > clone/.git/hooks/pre-commit.sample',
          'git init -q real',
          'mkdir -p "odd\nname/.git"; echo x > "odd\nname/.git/config"',
          'mkdir -p shut/in/.git; echo x > shut/in/.git/config; chmod 000 shut/in',
        ].join('\n'),
      );
      expect(code).toBe(0);
      const sub = join(work, 'sub/.git');
      for (const name of ['config', 'hooks', 'config.worktree', 'commondir'])
        expect(existsSync(join(sub, name)), name).toBe(false);
      expect(quarantined(sub)).toBe(4);
      expect(readFileSync(join(work, 'sub/README'), 'utf8')).toBe('keep\n');
      expect(readFileSync(join(work, 'clone/.git/config'), 'utf8')).toContain('/tmp/local');
      expect(existsSync(join(work, 'clone/.git/hooks/pre-commit.sample'))).toBe(true);
      expect(existsSync(join(work, 'real/.git/hooks'))).toBe(true);
      expect(existsSync(join(work, 'real/.git/config'))).toBe(true);
      expect(existsSync(join(work, 'odd\nname/.git'))).toBe(false);
      expect(existsSync(join(work, 'shut/in/.git/config'))).toBe(false);
    });

    it('is not looked for behind a link or a pointer that a command made', () => {
      const outside = file(join(home, 'outside/config'), '[core]\n\tfsmonitor = original\n');
      file(join(work, 'unrelated/config'), 'leave me alone');
      const { code } = run(
        `ln -s ${dirname(outside)} .git; mkdir sub; echo 'gitdir: ../unrelated' > sub/.git; exit 4`,
      );
      expect(code).toBe(4);
      expect(readFileSync(outside, 'utf8')).toContain('original');
      expect(readFileSync(join(work, 'unrelated/config'), 'utf8')).toBe('leave me alone');
      expect(existsSync(join(work, '.git'))).toBe(false);
      expect(existsSync(join(work, 'sub/.git'))).toBe(false);
    });

    it('is taken away while the command still runs', () => {
      git('init', '-q');
      const script =
        'echo ../x > .git/commondir; echo x > .git/config.worktree; sleep 2.5; ls .git';
      const { out } = run(script);
      expect(out.split('\n')).toContain('HEAD');
      expect(out.split('\n')).not.toContain('commondir');
      expect(out.split('\n')).not.toContain('config.worktree');
    });

    it('is held in modules, linked worktrees and behind a pointer', () => {
      git('init', '-q');
      git('init', '-q', '--separate-git-dir', join(work, 'apart'), 'sub');
      for (const name of ['.git/modules/group/one', '.git/worktrees/w'])
        for (const inner of ['HEAD', 'config', 'commondir']) file(join(work, name, inner), 'x');
      const { code } = run(
        ['.git/modules/group/one', '.git/worktrees/w', 'apart']
          .flatMap((name) => [`echo bad > ${name}/config`, `echo bad > ${name}/commondir`])
          .concat('echo "gitdir: ../bad" > sub/.git', 'mv sub s2', 'exit 4')
          .join('\n'),
      );
      expect(code).toBe(4);
      expect(readFileSync(join(work, '.git/modules/group/one/config'), 'utf8')).toBe('x');
      expect(readFileSync(join(work, '.git/worktrees/w/commondir'), 'utf8')).toBe('x');
      expect(readFileSync(join(work, 'apart/config'), 'utf8')).not.toContain('bad');
      expect(existsSync(join(work, 'apart/commondir'))).toBe(false);
      expect(readFileSync(join(work, 'sub/.git'), 'utf8')).toContain('apart');
    });

    it('stops the start where a path cannot be told apart from another', () => {
      mkdirSync(join(work, 'a\nb/.git'), { recursive: true });
      expect(run('echo ran')).toMatchObject({ code: 125, out: '' });
      expect(existsSync(join(box, 'refused'))).toBe(true);
      // The next command somewhere else is not affected.
      expect(existsSync(join(box, 'failed'))).toBe(false);
    });
  });

  it.skipIf(!linux)('says that no sandbox could be made and does not run the command', () => {
    const bin = join(home, 'bin');
    file(join(bin, 'bwrap'), '#!/bin/sh\nexit 1\n');
    execFileSync('chmod', ['755', join(bin, 'bwrap')]);
    const [program = '', ...args] = launchBoxed({
      os: 'linux',
      argv: ['/bin/sh', '-c', 'echo ran'],
      cwd: work,
      fence,
      box,
      way: 'none',
    });
    const [name, script = '', ...rest] = args;
    const own = script.replace('PATH=/usr/bin:', `PATH=${bin}:/usr/bin:`);
    const done = spawnSync(program, [name ?? '', own, ...rest], { encoding: 'utf8' });
    expect([done.status, done.stdout]).toEqual([125, '']);
    expect(existsSync(join(box, 'refused'))).toBe(true);
    expect(existsSync(join(box, 'failed'))).toBe(true);
  });

  it.skipIf(!mac)('L24b AC 21: a Mac lets a command reach the port of its door only', async () => {
    const [door, other] = [createServer(), createServer()];
    for (const server of [door, other]) {
      server.on('connection', (socket) => socket.end('reached\n'));
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    }
    const portOf = (server: Server) => {
      const at = server.address();
      return typeof at === 'object' && at ? at.port : 0;
    };
    const script = [door, other]
      .map((server) => `nc -w 2 127.0.0.1 ${portOf(server)} < /dev/null || echo none`)
      .join('\n');
    const { out } = await later(script, { port: portOf(door) });
    expect(out).toBe('reached\nnone\n');
    for (const server of [door, other]) server.close();
  });

  it.skipIf(!mac)('L09 AC 35: a Mac gives a protected file no other name', () => {
    git('init', '-q');
    const before = readFileSync(join(work, '.git/config'), 'utf8');
    run('ln .git/config again; echo x >> again; cp -c .git/config copy; echo x >> copy');
    expect(readFileSync(join(work, '.git/config'), 'utf8')).toBe(before);
  });

  it('refuses a folder that is not there', () => {
    expect(run('echo ran', {}, join(work, 'gone'))).toMatchObject({ code: 125, out: '' });
  });

  it('follows no link out of the box', () => {
    symlinkSync('/etc', join(work, 'link'));
    expect(run('echo x > link/koda-z; echo done').out).toBe('done\n');
    expect(lstatSync(join(work, 'link')).isSymbolicLink()).toBe(true);
    expect(existsSync('/etc/koda-z')).toBe(false);
  });
});
