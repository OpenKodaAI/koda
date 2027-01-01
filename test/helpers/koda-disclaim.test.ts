import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { ended, program, run, start } from './program';

/** `koda-disclaim` on a Mac (L23 §5.11). No other system has a responsible process. */

const PATH = '/usr/bin:/bin';

describe.skipIf(process.platform !== 'darwin')('koda-disclaim', () => {
  const own = async (args: string[], env: NodeJS.ProcessEnv = { PATH }) =>
    JSON.parse((await run('koda-disclaim', args, '', env)).out) as unknown;

  it('L23 AC 32: makes a program answer for itself', async () => {
    const itself = program('koda-disclaim');
    const said = (is: boolean) => ({ helper: 'koda-disclaim', protocol: 1, own: is });
    // The one that this test started answers to whoever is responsible for the test.
    expect(await own(['selftest'])).toEqual(said(false));
    expect(await own([itself, 'selftest'])).toEqual(said(true));
    expect(await own(['selftest'], { PATH, KODA_DISCLAIM_RUN: itself })).toEqual(said(true));
    // What it starts itself does not answer to the Core either: on macOS 15 each one is on its own.
    expect(await own(['/bin/sh', '-c', `'${itself}' selftest; :`])).toEqual(said(true));
  });

  it('keeps the process, its input, its arguments and its end', async () => {
    const child = start(
      'koda-disclaim',
      ['sh', '-c', 'cat; echo " $$ $0 $1"; exit 7', 'a', 'b c'],
      {
        PATH,
      },
    );
    child.stdin.end('hello');
    const { code, out } = await ended(child);
    expect(code).toBe(7);
    expect(out).toBe(`hello ${child.pid} a b c\n`);
  });

  it('a program that is named beside the arguments does not see how', async () => {
    const env = { PATH, KODA_DISCLAIM_RUN: '/bin/sh' };
    const { out } = await run(
      'koda-disclaim',
      ['-c', 'echo "[${KODA_DISCLAIM_RUN-none}] $0"', 'x'],
      '',
      env,
    );
    expect(out).toBe('[none] x\n');
  });

  it('says how it failed like a shell', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'koda-disclaim-'));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const text = join(dir, 'text');
    writeFileSync(text, 'text');
    const code = async (...args: string[]) => (await run('koda-disclaim', args, '', { PATH })).code;
    expect(await code()).toBe(64);
    expect(await code('koda-none')).toBe(127);
    expect(await code(text)).toBe(126);
  });
});
