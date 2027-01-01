import { createHash } from 'node:crypto';
import { mkdirSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { tempDir } from '../../kernel/testing';
import { createHostDesk, findDesk } from './desk';
import type { UserScreen } from './display';

/** `koda-desk` as a host with a Core finds and starts it (L23 §5.11, L24b §2.6). */

const uid = process.getuid?.() ?? -1;
const sha = (text: string) => createHash('sha256').update(text).digest('hex');

function placed() {
  const { path: bin, cleanup } = tempDir();
  onTestFinished(cleanup);
  let at = 1_000;
  const put = (text: string, name = sha(text), file = 'koda-desk') => {
    mkdirSync(join(bin, name), { recursive: true });
    const path = join(bin, name, file);
    writeFileSync(path, text);
    utimesSync(path, (at += 10), at);
    return path;
  };
  return { bin, put };
}

describe.skipIf(process.platform === 'win32')('koda-desk of a host', () => {
  it('is the newest one whose bytes are the ones of its folder', async () => {
    const { bin, put } = placed();
    expect(await findDesk(bin, uid)).toBeUndefined();
    const old = put('one');
    put('hook', sha('hook'), 'koda-hook');
    expect(await findDesk(bin, uid)).toBe(old);
    const now = put('two');
    put('changed', sha('three'));
    put('four', 'tools');
    const link = join(
      bin,
      sha('one').replace(/^./, (c) => (c === '0' ? '1' : '0')),
    );
    mkdirSync(link);
    symlinkSync(old, join(link, 'koda-desk'));
    expect(await findDesk(bin, uid)).toBe(now);
    // One of another user is not started.
    expect(await findDesk(bin, uid + 1)).toBeUndefined();
    expect(await findDesk(join(bin, 'none'), uid)).toBeUndefined();
  });

  it('L23 AC 32: is a child with pipes, which nobody else can speak to', async () => {
    const { bin, put } = placed();
    const program = put('one');
    const [stdin, stdout, stderr] = [new PassThrough(), new PassThrough(), new PassThrough()];
    const stop = vi.fn(() => Promise.resolve());
    const exited = new Promise<never>(() => undefined);
    const spawn = vi.fn(() => Promise.resolve({ stdin, stdout, stderr, exited, stop }));
    let screen: UserScreen | null = { kind: 'x11', display: ':7', xAuthority: '/home/ada/.X' };
    const open = createHostDesk({ bin, uid, screen: () => screen, spawn });
    const pipe = await open();
    expect(spawn.mock.calls).toEqual([[program, ['stdio', ':7', '/home/ada/.X']]]);
    expect(pipe.stdout).toBe(stdout);
    // What it says there is read, so that it does not wait, and kept nowhere.
    expect(stderr.isPaused()).toBe(false);
    pipe.close();
    expect(stop).toHaveBeenCalledTimes(1);

    screen = { kind: 'x11', display: ':7', xAuthority: null };
    await open();
    expect(spawn).toHaveBeenLastCalledWith(program, ['stdio', ':7']);
  });

  it('L23 §5.11: does not start without a session, under Wayland or without a program', async () => {
    const { bin, put } = placed();
    const spawn = vi.fn();
    let screen: UserScreen | null = { kind: 'x11', display: ':7', xAuthority: null };
    const open = createHostDesk({ bin, uid, screen: () => screen, spawn });
    const none = { code: 'computer.unsupported' };
    await expect(open()).rejects.toMatchObject(none);
    put('one');
    screen = null;
    await expect(open()).rejects.toMatchObject(none);
    screen = { kind: 'wayland', display: ':1', xAuthority: null };
    await expect(open()).rejects.toMatchObject(none);
    expect(spawn).not.toHaveBeenCalled();
  });
});
