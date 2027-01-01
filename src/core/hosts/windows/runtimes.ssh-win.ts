import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, win32 } from 'node:path';
import { Readable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { windowsPin, windowsRuntime } from '../../../../test/fixtures/runtime-windows';
import { createIdGenerator, KodaError, realClock } from '../../kernel';
import { createHostInstaller, type InstallHost } from '../install';
import { realWindows, type RealWindows } from './testing-real';

/**
 * Node for the MCP servers of a real Windows host, and their folders, in Windows PowerShell 5.1 (CI
 * job `ssh-windows`, L24b §5.34). The archive holds the Node of the runner, so nobody asks a vendor.
 */

const MINUTES = 60_000;
/** With its folder in front, this name is longer than the 260 characters of old. */
const DEEP = Array.from({ length: 4 }, (_, at) => String(at).repeat(70)).join('\\');
/** What a step said, for a reader that has only the log of the job. */
const told = (error: unknown) =>
  error instanceof KodaError ? JSON.stringify([error.code, error.messageRef, error.detail]) : error;

const nothing = () => Promise.reject(new Error('nothing is brought but the archive'));

describe('what Koda keeps on a real Windows host for MCP servers', () => {
  let there: RealWindows;
  let host: InstallHost;
  beforeAll(async () => {
    there = await realWindows(false);
    host = { ...there.driver, target: 'win32-x64' };
  }, MINUTES);
  afterAll(() => there?.close());

  it('L24b AC 56: unpacks a Node, runs it and removes it', { timeout: 10 * MINUTES }, async () => {
    const node = { kind: 'node', version: process.versions.node } as const;
    const archive = windowsRuntime({
      ...node,
      files: { 'node.exe': readFileSync(process.execPath) },
    });
    const signal = AbortSignal.timeout(9 * MINUTES);
    const installer = createHostInstaller({
      builds: {
        manifest: { coreBundles: {}, hostHelpers: {} },
        helper: nothing,
        download: nothing,
      },
      ids: createIdGenerator(realClock),
    });
    const steps: string[] = [];
    const ensure = () =>
      installer.ensureRuntime(
        host,
        // Nobody listens there, so the archive goes through this computer.
        windowsPin(node, archive, '127.0.0.1:9'),
        () => Promise.resolve(Readable.from([archive])),
        { signal, onStep: (step) => steps.push(step) },
      );
    const first = await ensure().catch((error: unknown) => {
      throw new Error(`${steps.join()} ${String(told(error))}`);
    });
    const folder = `${there.driver.home}\\.koda\\runtime\\node-${node.version}`;
    expect(first).toEqual({ reused: false, program: `${folder}\\node.exe` });
    expect(await ensure()).toEqual({ ...first, reused: true });
    expect(await installer.claimRuntimes(host, [node], signal)).toEqual({ removed: [] });
    const list = `${there.driver.home}\\.koda\\n\\${host.namespace}\\runtimes`;
    const read = await there.driver.files.read(list, { offset: 0, length: 100 });
    expect(read.toString()).toBe(`node-${node.version}\n`);

    // Nobody names it any more, and it is two days old.
    const aged = await there.driver.script(
      `(Get-Item -LiteralPath '${folder}\\.complete' -Force).LastWriteTimeUtc=[DateTime]::UtcNow.AddDays(-2)\n`,
      { timeoutMs: MINUTES, signal },
    );
    expect(aged).toMatchObject({ code: 0 });
    const removed = await installer.claimRuntimes(host, [], signal);
    expect(removed).toEqual({ removed: [`node-${node.version}`] });
    expect(await there.driver.files.lstat(folder)).toBeNull();
  });

  it(
    'L15 AC 33: sees a change below a long name, and takes such a folder away',
    { timeout: 5 * MINUTES },
    async () => {
      const servers = there.driver.native?.servers;
      if (!servers) throw new Error('no folders of servers');
      const all = there.folder('pkgs');
      const own = join(all, 'example@1.2.0', 'mcp_1-A');
      const deep = win32.toNamespacedPath(join(own, DEEP));
      mkdirSync(deep, { recursive: true });
      writeFileSync(join(deep, 'index.js'), 'one');
      const before = await servers.digest(own);
      expect(await servers.digest(own)).toBe(before);
      writeFileSync(join(deep, 'index.js'), 'two');
      expect(await servers.digest(own)).not.toBe(before);
      await servers.drop(all, 'mcp_1');
      expect(await there.driver.files.lstat(own)).toBeNull();
      expect(await there.driver.files.lstat(join(all, 'example@1.2.0'))).not.toBeNull();
    },
  );
});
