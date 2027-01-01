import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { buffer } from 'node:stream/consumers';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { tempDir } from '../../kernel/testing';
import { followJob, GROUPED, runPlain, startJob, WRAPPER } from './job-scripts';
import { startPipes } from './live-scripts';

/** What the programs of one system do otherwise, in the place of its own ones. */

/** The `dd` of Ubuntu 26.04 and of macOS with a count: it collects until a block is full. */
const COLLECTING = `#!/bin/sh
all=$(cat; echo .) && printf %s "\${all%.}"
`;
const place = { os: 'darwin', path: null, run: '/tmp/run' };
let folder: string;
let bin: string;
beforeEach(() => {
  const made = tempDir('koda-jobs-');
  onTestFinished(() => made.cleanup());
  folder = made.path;
  bin = join(folder, 'bin');
  mkdirSync(bin);
});
const program = (name: string, text: string) =>
  writeFileSync(join(bin, name), text, { mode: 0o755 });

/** Runs the shell with those programs first, as the leader of a group. */
async function shell(args: readonly string[], input = '') {
  const child = spawn('/bin/sh', args, {
    detached: true,
    env: { PATH: `${bin}:/usr/bin:/bin` },
  });
  onTestFinished(() => void child.kill('SIGKILL'));
  // Its input stays open: the end of it is the end of the channel.
  child.stdin.write(input);
  const code = new Promise<number | null>((resolve) => child.once('exit', resolve));
  const [stdout, stderr] = await Promise.all([buffer(child.stdout), buffer(child.stderr)]);
  return { stdout: stdout.toString(), stderr: stderr.toString(), code: await code };
}

describe.skipIf(process.platform === 'win32')('the scripts of a job', () => {
  it('R5413: keeps what a command says while it goes on, whatever other programs collect', async () => {
    for (const name of ['dd', 'head']) program(name, COLLECTING);
    const base = join(folder, 'job');
    const waits =
      'echo one; echo two >&2; while [ ! -f "$0" ]; do sleep 0.02; done; echo end; exit 3';
    const command = ['/bin/sh', '-c', waits, join(folder, 'go')];
    const job = shell(['-c', WRAPPER, 'koda', base, '022', '/usr/bin:/bin', ...command]);
    const said = (end: string) =>
      existsSync(`${base}.${end}`) ? readFileSync(`${base}.${end}`, 'utf8') : '';
    await expect
      .poll(() => [said('out'), said('err')], { timeout: 10_000 })
      .toEqual(['one\n', 'two\n']);
    writeFileSync(join(folder, 'go'), '');
    expect((await job).code).toBe(3);
    expect([said('out'), said('err')]).toEqual(['one\nend\n', 'two\n']);
    expect(existsSync(`${base}.full`)).toBe(false);
  });

  it('R5413: has nothing in the files of the outputs that the command did not say', async () => {
    const base = join(folder, 'job');
    // Whoever follows the command reads from the moment that this file is there.
    program('mv', `#!/bin/sh\nwc -c < '${base}.out' >> '${folder}/sizes'\nexec /bin/mv "$@"\n`);
    const args = ['-c', WRAPPER, 'koda', base, '022', '/usr/bin:/bin', 'echo', 'said'];
    expect((await shell(args)).code).toBe(0);
    const sizes = readFileSync(join(folder, 'sizes'), 'utf8').trim().split(/\s+/);
    expect(sizes).toEqual(['0', '5']);
  });

  it('L24b §5.6: without setsid only the command gets a group, and job control is over after it', async () => {
    // As on macOS, which has no such program. Its `sh` is bash under that name, and under its own one
    // it would read the start files of the user here.
    symlinkSync('/bin/bash', join(bin, 'sh'));
    const script = `command() { return 1; }
${GROUPED}exec 3< /dev/null
grouped /bin/sh -c '[ "$(ps -o pgid= -p "$$" | tr -d " ")" = "$$" ] && echo leads'
wait "$!"
case $- in *m*) echo on ;; *) echo off ;; esac`;
    expect(await shell(['-c', 'exec sh -c "$0"', script])).toEqual({
      stdout: 'leads\noff\n',
      stderr: '',
      code: 0,
    });
  });

  // A pipe of macOS holds 8 KiB, so no read gives more. Linux can make one as small.
  it.runIf(process.platform === 'linux')(
    'R5439: keeps a long output that comes in small pieces without a program for each one',
    { timeout: 60_000 },
    async () => {
      const looks = join(folder, 'looks');
      program('wc', `#!/bin/sh\necho >> '${looks}'\nexec /usr/bin/wc "$@"\n`);
      const small = 'python3 -c "import fcntl; fcntl.fcntl(1, fcntl.F_SETPIPE_SZ, 4096)"';
      const command = ['/bin/sh', '-c', `${small} && head -c 9000000 /dev/zero`];
      const base = join(folder, 'job');
      const args = ['-c', WRAPPER, 'koda', base, '022', '/usr/bin:/bin', ...command];
      expect((await shell(args)).code).toBe(0);
      const kept = readFileSync(`${base}.out`).length;
      expect(kept).toBeGreaterThanOrEqual(8 * 1024 * 1024);
      expect(kept).toBeLessThan(8 * 1024 * 1024 + 65_536);
      expect(readFileSync(looks, 'utf8').length).toBeLessThan(200);
    },
  );

  it('gives both outputs from an offset, and how the command ended', async () => {
    const files = { pid: '1 1\n', out: 'one\ntwo\n', err: 'three\n', status: '3\n' };
    for (const [name, text] of Object.entries(files))
      writeFileSync(join(folder, `prc_1.${name}`), text);
    const script = followJob({ ...place, run: folder }, 'prc_1', { out: 4, err: 0 }, 'koda-mark');
    const { stdout, stderr } = await shell(['-s'], script);
    expect(stdout).toBe('koda-mark\ntwo\n');
    expect(stderr).toBe('koda-mark 1 1\nthree\nkoda-mark end 3 \n');
  });
});

it('R5242: no script shares the input of its shell with a second one', () => {
  const command = { argv: ['true'], cwd: '/', env: {} };
  const use = { mark: 'koda-mark', folder: '/tmp/k', under: ['/bin/sh'] };
  const scripts = [
    followJob(place, 'prc_1', { out: 0, err: 0 }, 'koda-mark'),
    runPlain(command, place, 'koda-mark', 3),
    startJob(command, place, 'prc_1', 'koda-mark'),
    startPipes(command, place, use),
  ];
  for (const script of scripts) expect(script).not.toMatch(/\d<&0/);
});

it('R5247: no script writes `--` after the mode of `chmod`, which macOS takes for a file', () => {
  const core = join(import.meta.dirname, '../..');
  const files = readdirSync(core, { recursive: true, encoding: 'utf8' }).filter(
    (name) => name.endsWith('.ts') && !/\.(?:test|ssh)\.ts$/.test(name),
  );
  expect(files.length).toBeGreaterThan(1_000);
  const odd = files.filter((name) =>
    /\bchmod (?:-\w+ )*[\w=,+]+ -- /.test(readFileSync(join(core, name), 'utf8')),
  );
  expect(odd).toEqual([]);
});
