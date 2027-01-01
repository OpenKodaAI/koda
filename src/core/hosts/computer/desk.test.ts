import { execFile } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { tempDir } from '../../kernel/testing';
import type { HostLink } from '../ports';
import { deskScript, openHostDesk } from './desk';

/** How `koda-desk` starts in the session of the user of a host without a Core (L23 §5.11). */

const NO_DISPLAY = '{"event":"no-display","protocol":1}\n';

/** The script with a `/proc` of its own: one process of this user for each environment. */
async function started(...environments: string[][]): Promise<string> {
  const { path, cleanup } = tempDir("koda-it's-");
  onTestFinished(cleanup);
  environments.forEach((lines, at) => {
    mkdirSync(join(path, 'proc', String(at + 100)), { recursive: true });
    writeFileSync(join(path, 'proc', String(at + 100), 'environ'), lines.join('\0') + '\0');
  });
  const program = join(path, 'koda-desk');
  writeFileSync(
    program,
    '#!/bin/sh\necho "$1 $DISPLAY ${XAUTHORITY-none} ${WAYLAND_DISPLAY-none}"\n',
    { mode: 0o755 },
  );
  return new Promise((done) => {
    const env = { PATH: process.env['PATH'], DISPLAY: 'localhost:10.0', XAUTHORITY: '/of/ssh' };
    const child = execFile('/bin/sh', ['-s'], { env }, (_, out) => done(out));
    child.stdin?.end(deskScript(program, join(path, 'proc')));
  });
}

describe.skipIf(process.platform === 'win32')('the session of the user of a host', () => {
  it('L23 §5.11: is found by what its programs were started with', async () => {
    expect(
      await started(['HOME=/home/ada'], ['A=1', 'DISPLAY=:7', 'XAUTHORITY=/home/ada/.X']),
    ).toBe('stdio :7 /home/ada/.X none\n');
    // One without the sign-in is not the last word, and the one of the SSH login is none.
    expect(await started(['DISPLAY=:7'], ['XAUTHORITY=/run/x', 'DISPLAY=:7.0'])).toBe(
      'stdio :7.0 /run/x none\n',
    );
    expect(await started(['DISPLAY=:7'])).toBe('stdio :7 none none\n');
  });

  it('L23 §5.11: is none under Wayland, over SSH, from root or without a screen', async () => {
    expect(await started()).toBe(NO_DISPLAY);
    expect(await started(['HOME=/home/ada'])).toBe(NO_DISPLAY);
    expect(await started(['DISPLAY=localhost:10.0', 'XAUTHORITY=/a'])).toBe(NO_DISPLAY);
    expect(await started(['DISPLAY=:7;reboot'], ['DISPLAY=:$(id)'])).toBe(NO_DISPLAY);
    expect(await started(['DISPLAY=:7', 'SUDO_UID=1000'])).toBe(NO_DISPLAY);
    expect(await started(['DISPLAY=:7'], ['WAYLAND_DISPLAY=wayland-0'])).toBe(NO_DISPLAY);
    expect(await started(['DISPLAY=:7'], ['XDG_SESSION_TYPE=wayland'])).toBe(NO_DISPLAY);
  });

  it('a value of another program is never a command', async () => {
    const line = "$(echo hacked)`echo hacked`'; echo hacked #";
    const said = await started([`DISPLAY=:1`, `XAUTHORITY=/home/${line}`, `X=${line}`]);
    expect(said).toBe(`stdio :1 /home/${line} none\n`);
  });

  it('is served over one command, and ends with it', async () => {
    const [stdin, stdout, stderr] = [new PassThrough(), new PassThrough(), new PassThrough()];
    const channel = { stdin, stdout, stderr, exited: new Promise(() => undefined), close: vi.fn() };
    const exec = vi.fn(() => Promise.resolve(channel));
    const link = { exec } as unknown as Pick<HostLink, 'exec'>;
    const { signal } = new AbortController();
    const pipe = await openHostDesk(link, '/home/ada/.koda/bin/koda-desk', signal);
    // The command names nothing. A list of processes shows it to everybody on the host.
    expect(JSON.stringify(exec.mock.calls[0])).not.toContain('koda-desk');
    expect(String(stdin.read())).toBe(deskScript('/home/ada/.koda/bin/koda-desk'));
    expect(stderr.isPaused()).toBe(false);
    pipe.close();
    expect(channel.close).toHaveBeenCalledTimes(1);
  });
});
