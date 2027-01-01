import { mkdirSync, promises as fsp } from 'node:fs';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { Readable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  fakeWindows,
  hasPowerShell,
  hasWine,
  ownName,
  windowsName,
} from '../../hosts/posix/testing';
import { realClock } from '../../kernel';
import { workspaceContract } from '../contract';
import { rootsGuard } from '../guard';
import { purgeTrash } from '../local/tree-ops';
import { hostWorkspace } from './testing';

/**
 * The tools on a Windows host (L08 §5.7, L24b §5.30), with its scripts in PowerShell 7 and its
 * helper in wine. The same suite runs on a real one (`windows-host.ssh-win.ts`).
 */

/** The files of that host, touched from here. */
const files = {
  mkdir: (path: string, options?: { recursive: boolean }) => fsp.mkdir(ownName(path), options),
  writeFile: (path: string, words: string) => fsp.writeFile(ownName(path), words),
  readFile: (path: string, encoding: 'utf8') => fsp.readFile(ownName(path), encoding),
  readdir: (path: string) => fsp.readdir(ownName(path)),
  symlink: (target: string, path: string) => fsp.symlink(ownName(target), ownName(path)),
  readlink: (path: string) => fsp.readlink(ownName(path)),
  link: (from: string, path: string) => fsp.link(ownName(from), ownName(path)),
  rm: (path: string, options: { recursive: boolean }) => fsp.rm(ownName(path), options),
};

describe.each([
  { tier: 'powershell', there: hasPowerShell },
  { tier: 'winsup', there: hasWine },
] as const)('a Windows host with $tier', ({ tier, there }) => {
  let host: Awaited<ReturnType<typeof fakeWindows>>;
  let n = 0;
  beforeAll(async () => {
    if (there) host = await fakeWindows(tier);
  }, 60_000);
  afterAll(() => host?.close());

  function open(options: Parameters<typeof hostWorkspace>[2] = {}) {
    const base = join(host.home, `case-${(n += 1)}`);
    const [root, outside, denied] = ['root', 'outside', '.ssh'].map((name) => {
      mkdirSync(join(base, name), { recursive: true });
      return windowsName(join(base, name));
    }) as [string, string, string];
    const guard = rootsGuard({
      ...{ readRoots: [], writeRoots: [root], denylist: [denied] },
      caseInsensitive: true,
    });
    const { trash } = host.driver;
    return {
      ...{ root, outside, denied, files, trashDir: trash },
      ...hostWorkspace(host.driver, guard, options),
      purge: (ms: number) => purgeTrash(ownName(trash), realClock.now() + ms, 7),
      pass: () => undefined,
      async cleanup() {
        for (const name of await files.readdir(trash))
          await files.rm(`${trash}\\${name}`, { recursive: true });
      },
    };
  }

  // Wine takes a link of this computer for what it leads to, so the suite is for tier 2 here.
  describe.runIf(there && tier === 'powershell')('its files', () => {
    workspaceContract('SshWorkspace over a Windows host', () => Promise.resolve(open()));
  });

  const opts = (cwd: string, more: object = {}) => ({
    ...{ cwd, env: {}, timeoutMs: 0, signal: new AbortController().signal },
    ...more,
  });
  const [shell, print] =
    tier === 'winsup'
      ? ['C:\\windows\\system32\\cmd.exe', ['/d', '/c', 'echo one& exit 3']]
      : [windowsName('/bin/sh'), ['-c', 'echo one; sleep 0.3; exit 3']];

  it.runIf(there)(
    'runs a command of a tool and says how it ended',
    { timeout: 60_000 },
    async () => {
      const f = open();
      expect(f.ws.platform).toBe('win32');
      const handle = await f.ws.exec(shell as string, print as string[], opts(f.root));
      expect((await text(Readable.from(handle.output))).trim()).toBe('one');
      expect(await handle.exited).toEqual({ exitCode: 3, signal: null });
      expect(f.audited).toMatchObject([{ exitCode: 3 }]);
    },
  );

  it.runIf(there)('connects the pipes of a program', { timeout: 60_000 }, async () => {
    const f = open();
    const argv =
      tier === 'winsup'
        ? [shell as string, '/d', '/c', 'more & exit 4']
        : [windowsName('/bin/sh'), '-c', 'cat; exit 4'];
    const handle = await f.ws.spawn(
      argv,
      opts(f.root, { streaming: true, stdin: 'pipe', owner: 'mcp' }),
    );
    handle.write(Buffer.from('one\r\ntwo\r\n'));
    handle.endInput();
    expect((await text(Readable.from(handle.output))).replaceAll('\r', '')).toBe('one\ntwo\n');
    expect(await handle.exited).toEqual({ exitCode: 4, signal: null });
  });

  it.runIf(there)('ends a command when its caller stops', { timeout: 60_000 }, async () => {
    const f = open();
    const abort = new AbortController();
    const argv =
      tier === 'winsup' ? ['/d', '/c', 'ping -n 60 127.0.0.1'] : ['-c', 'echo begun; sleep 60'];
    const handle = await f.ws.exec(shell as string, argv, opts(f.root, { signal: abort.signal }));
    abort.abort();
    const { signal } = await handle.exited;
    // Ctrl+Break ends a program of wine without the code that Windows gives it.
    if (tier === 'powershell') expect(signal).toMatch(/^SIG(TERM|KILL)$/);
    if (tier === 'winsup') expect(await f.ws.listListeningPorts([handle.pid])).toEqual([]);
  });
});
