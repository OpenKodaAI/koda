import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import type { HostTarget } from '@koda/contracts/host-builds';
import type { SpawnedProcess } from '../../processes';
import { fakeChildren } from '../../../../test/fixtures/desk-children';
import { createKernelMeta } from '../../db';
import { migratedTestDb } from '../../db/testing';
import { tempDir } from '../../kernel/testing';
import { hostDesks } from './m10-computer-desks';
import { deskHere } from './m11-desk-here';

/** Which way leads to the screen of a host (L23 §5.11): here on the desktop, there on the host. */

const NS = 'ABCDEFGHJKMNPQRSTVWXYZ2345';
type Desks = Parameters<typeof hostDesks>;
type Here = Parameters<typeof deskHere>;

function kernel() {
  const t = migratedTestDb();
  onTestFinished(() => t.close());
  return { ...t, meta: createKernelMeta(t) };
}

describe('the screens that the desktop uses', () => {
  function desktop(
    os: string,
    arch: string,
    kind: string | null,
    has: readonly HostTarget[] = ALL,
  ) {
    const caps = {
      platform: os.startsWith('Windows') ? 'windows' : 'posix',
      os,
      arch,
      glibc: '2.39',
    };
    const link = { hostId: 'h1' };
    const place = vi.fn(() => Promise.resolve('/there'));
    const desks = hostDesks(
      { ...kernel(), settings: { get: () => true } } as unknown as Desks[0],
      {
        rows: { find: () => ({ capabilities: { ...caps, display: { kind } } }) },
        links: { current: () => link },
        desk: { offered: (target: HostTarget) => has.includes(target), place },
      } as unknown as Desks[1],
    );
    onTestFinished(() => desks.close());
    return { desks, place };
  }
  const ALL = ['linux-x64', 'darwin-arm64', 'win32-x64', 'win32-arm64'] as const;

  it.each([
    ['Darwin', 'arm64', 'aqua', 'darwin-arm64'],
    ['Windows 10.0.26100.0', 'AMD64', 'win-interactive', 'win32-x64'],
    ['Windows 10.0.26100.0', 'ARM64', 'win-interactive', 'win32-arm64'],
  ])(
    'L23 AC 32: %s on %s gets its program for the Core there, and is no screen over SSH alone',
    async (os, arch, kind, target) => {
      const { desks, place } = desktop(os, arch, kind);
      expect(await desks.ready('h1')).toBe(true);
      expect(place).toHaveBeenCalledWith('h1', target, expect.any(AbortSignal));
      expect(desks.has('h1')).toBe(false);
      // One attempt for each connection.
      await desks.ready('h1');
      expect(place).toHaveBeenCalledTimes(1);
    },
  );

  it('L23 AC 31: X11 needs no Core, and a host without a person or a program has no screen', async () => {
    const linux = desktop('Linux', 'x86_64', 'x11');
    expect(linux.desks.has('h1')).toBe(true);
    expect(await linux.desks.ready('h1')).toBe(true);
    for (const { desks, place } of [
      desktop('Darwin', 'arm64', null),
      desktop('Windows 10.0.26100.0', 'AMD64', null),
      desktop('Linux', 'x86_64', 'wayland'),
      desktop('Darwin', 'x86_64', 'aqua'),
      desktop('FreeBSD', 'amd64', 'x11'),
    ]) {
      expect(await desks.ready('h1')).toBe(false);
      expect(desks.has('h1')).toBe(false);
      expect(place).not.toHaveBeenCalled();
    }
  });
});

describe('the screen of the host that this Core runs on', () => {
  function core(platform: string, answer: Parameters<typeof fakeChildren>[0] = () => 'serves') {
    const { path: home, cleanup } = tempDir('koda-home-');
    onTestFinished(cleanup);
    const children = fakeChildren(answer);
    const root = join(home, '.koda/n', NS, 'data');
    mkdirSync(root, { recursive: true });
    const envs: unknown[] = [];
    const desk = deskHere(
      {
        ...kernel(),
        ports: { runtime: { platform }, osUser: { homeDir: home } },
        opened: { layout: { root } },
      } as unknown as Here[0],
      () => null,
      {
        spawn: ({ command, args, env, cwd, owner, sandboxed }: Record<string, unknown>) => {
          envs.push({ env, cwd, owner, sandboxed });
          return children.spawn(command as string, args as string[]) as unknown as SpawnedProcess;
        },
      } as unknown as Here[2],
    );
    onTestFinished(() => desk.close());
    return { desk, home, envs, ...children };
  }

  it('L23 AC 32: on Windows it is started for this namespace, with nothing of this Core in its environment', async () => {
    const user = 'S-1-5-21-1-1-1-1000';
    const { desk, home, envs, lines, started } = core('win32', (_, [word]) =>
      word === 'bridge'
        ? 'serves'
        : { code: 0, words: word === 'session' ? `{"session":"active","user":"${user}"}` : '' },
    );
    const bin = join(home, '.koda/bin', createHash('sha256').update('desk').digest('hex'));
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'koda-desk.exe'), 'desk');
    const opening = desk.host.call('computer.displays', {}).catch(() => undefined);
    await vi.waitFor(() => expect(lines()).toContain(`/Run /TN koda-desk-${NS}`));
    expect(started[0]?.command).toBe(join(bin, 'koda-desk.exe'));
    for (const one of envs)
      expect(one).toEqual({
        env: { USERPROFILE: home, SystemRoot: process.env['SystemRoot'] ?? 'C:\\Windows' },
        ...{ cwd: home, owner: 'tool', sandboxed: false },
      });
    await desk.close();
    // The Core ends while the program is on its way to the screen.
    expect(started.find(({ args }) => args[0] === 'bridge')?.stopped).toBe(true);
    const all = started.length;
    await expect(desk.host.call('computer.displays', {})).rejects.toMatchObject({
      code: 'computer.driver_failed',
    });
    expect(started).toHaveLength(all);
    await opening;
  });

  it.each(['darwin', 'win32'])(
    'L23 AC 32: on %s without the program it starts nothing',
    async (platform) => {
      const { desk, started } = core(platform);
      await expect(desk.host.call('computer.displays', {})).rejects.toMatchObject({
        code: 'computer.unsupported',
      });
      expect(started).toEqual([]);
    },
  );
});
