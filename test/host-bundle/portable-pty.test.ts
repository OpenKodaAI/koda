import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { spawn } from '../../scripts/host-bundle/portable/pty';

const hasScript = spawnSync('script', ['--version']).error === undefined;

function terminal(command: string, args: string[], env: Record<string, string> = {}) {
  const pty = spawn(command, args, {
    cwd: tmpdir(),
    env: { PATH: process.env.PATH ?? '', LC_ALL: 'C', ...env },
    cols: 100,
    rows: 30,
    name: 'xterm-256color',
  });
  let output = '';
  const seen: (() => void)[] = [];
  pty.onData((text) => {
    output += text;
    seen.forEach((look) => look());
  });
  const exit = new Promise<{ exitCode: number; signal?: number }>((resolve) => pty.onExit(resolve));
  onTestFinished(async () => {
    pty.kill('SIGKILL');
    await exit;
  });
  const shows = (text: string) =>
    new Promise<void>((resolve) => {
      const look = () => {
        if (output.includes(text)) resolve();
      };
      seen.push(look);
      look();
    });
  return { pty, exit, shows, output: () => output };
}

// Windows has bundles of its own, and `portable` is for POSIX systems only.
describe.skipIf(process.platform === 'win32' || !hasScript)(
  'node-pty on the `script` of the host (L24b §5.29, R5285)',
  () => {
    it('gives a program a terminal with a size, its words, its environment and its exit code', async () => {
      // bash sets `SHELL` for itself, so the question is what a program of it is given.
      const words = `test -t 0 && test -t 1 && stty size && echo "[$1][$2]$TERM $KEPT:$(env | grep ^SHELL=)."; exit 7`;
      const run = terminal('sh', ['-c', words, 'sh', "it's $HOME", 'a  b'], { KEPT: 'kept' });
      expect(await run.exit).toEqual({ exitCode: 7 });
      expect(run.output()).toContain('30 100');
      expect(run.output()).toContain("[it's $HOME][a  b]xterm-256color kept:.");
      expect(run.pty.pid).toBeGreaterThan(1);
    });

    it('reads a `tty` that writes no line end, as that of Ubuntu 26.04', async () => {
      const bin = mkdtempSync(join(tmpdir(), 'koda-tty-'));
      onTestFinished(() => rmSync(bin, { recursive: true, force: true }));
      const PATH = process.env.PATH ?? '';
      const words = '#!/bin/sh\nprintf %s "$(PATH=${PATH#*:} tty)"\n';
      writeFileSync(join(bin, 'tty'), words, { mode: 0o755 });
      const run = terminal('sh', ['-c', 'exit 3'], { PATH: `${bin}${delimiter}${PATH}` });
      expect(await run.exit).toEqual({ exitCode: 3 });
    });

    it('knows a program that is over before anybody looked', async () => {
      const bin = mkdtempSync(join(tmpdir(), 'koda-mv-'));
      onTestFinished(() => rmSync(bin, { recursive: true, force: true }));
      const PATH = process.env.PATH ?? '';
      // The first word and the end come one right after the other, as on a fast Mac.
      const words = '#!/bin/sh\nPATH=${PATH#*:} mv "$@"; : > "${2%/*}/over"\n';
      writeFileSync(join(bin, 'mv'), words, { mode: 0o755 });
      const run = terminal('sh', ['-c', 'exit 5'], { PATH: `${bin}${delimiter}${PATH}` });
      expect(await run.exit).toEqual({ exitCode: 5 });
    });

    it('R5415: gives a `script` that refuses a socket a plain pipe, as that of macOS', async () => {
      const bin = mkdtempSync(join(tmpdir(), 'koda-script-'));
      onTestFinished(() => rmSync(bin, { recursive: true, force: true }));
      const PATH = process.env.PATH ?? '';
      const words = [
        '#!/bin/sh',
        // A named pipe of macOS is a pair of sockets, and its answer to `script` is that of one.
        'case $(readlink /proc/self/fd/0) in socket:*|/*)',
        '  echo "script: tcgetattr/ioctl: refused" >&2; exit 1 ;; esac',
        'PATH=${PATH#*:} exec script "$@"',
      ].join('\n');
      writeFileSync(join(bin, 'script'), words, { mode: 0o755 });
      const run = terminal('sh', ['-c', 'read -r x; echo "got $x"; exit 4'], {
        PATH: `${bin}${delimiter}${PATH}`,
      });
      run.pty.write('hello\r');
      expect(await run.exit).toEqual({ exitCode: 4 });
      expect(run.output()).toContain('got hello');
    });

    it('writes to the program and tells it a new size', async () => {
      const words = 'echo ready; while read -r x; do echo "got $x at $(stty size)"; done';
      const run = terminal('sh', ['-c', words]);
      await run.shows('ready');
      run.pty.resize(120, 40);
      run.pty.write('hello\r');
      await run.shows('got hello at 40 120');
      run.pty.write('\u0004');
      expect(await run.exit).toEqual({ exitCode: 0 });
    });

    it('ends with its session leader, whose id it has', async () => {
      const run = terminal('sh', ['-c', 'echo "leader $PPID"; exec sleep 600']);
      await run.shows(`leader ${run.pty.pid}`);
      run.pty.kill('SIGKILL');
      expect(await run.exit).toEqual({ exitCode: 0, signal: 9 });
    });
  },
);
