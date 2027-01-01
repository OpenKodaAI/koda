import { existsSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  windowsPin,
  windowsRuntime,
  type WindowsRuntime,
} from '../../../../../test/fixtures/runtime-windows';
import { createIdGenerator, FakeClock } from '../../../kernel';
import { fakeWindows, hasPowerShell, windowsName, type FakeWindows } from '../../windows/testing';
import { createHostInstaller } from '../installer';
import type { InstallHost } from '../ports';
import { smallWindowsBundle, windowsBuilds } from './testing';

/** Node and uv for the MCP servers of a Windows host (L24b §5.34), with its scripts in PowerShell 7. */

const NODE: WindowsRuntime = { kind: 'node', version: '26.15.0' };
const UV: WindowsRuntime = { kind: 'uv', version: '0.13.16' };
const OTHER = 'ZZCDEFGHJKMNPQRSTVWXYZ2345';
const signal = new AbortController().signal;
const ids = createIdGenerator(new FakeClock());
const installer = createHostInstaller({ builds: windowsBuilds(smallWindowsBundle()), ids });

describe.runIf(hasPowerShell)('a runtime on a Windows host', { timeout: 120_000 }, () => {
  let there: FakeWindows;
  let host: InstallHost;
  const at = (...path: string[]) => join(there.home, '.koda', ...path);
  const names = () => readdirSync(at('runtime')).sort();
  const old = (name: string) =>
    utimesSync(at('runtime', name, '.complete'), 1_700_000_000, 1_700_000_000);
  /** Through this computer: nobody listens where the host asks. */
  const install = (of: WindowsRuntime, served?: Buffer) => {
    const archive = windowsRuntime(of);
    return installer.ensureRuntime(
      host,
      windowsPin(of, archive, '127.0.0.1:9'),
      () => Promise.resolve(Readable.from([served ?? archive])),
      { signal },
    );
  };
  const refused = (step: string, reason: string) => ({
    code: 'host.install_failed',
    messageRef: { params: { step, reason } },
  });

  beforeEach(async () => {
    there = await fakeWindows('powershell');
    host = { ...there.driver, target: 'win32-x64' };
  });
  afterEach(() => there.close());

  it('L24b AC 56: Node loses the folder on top, uv has none, and both are there once', async () => {
    const node = await install(NODE);
    expect(node).toEqual({
      reused: false,
      program: windowsName(at('runtime', 'node-26.15.0', 'node.exe')),
    });
    expect(existsSync(at('runtime/node-26.15.0/node_modules/npm/bin/npm-cli.js'))).toBe(true);
    const uv = await install(UV);
    expect(uv.program).toBe(windowsName(at('runtime', 'uv-0.13.16', 'uv.exe')));
    expect(names()).toEqual(['node-26.15.0', 'uv-0.13.16']);
    expect(await install(NODE)).toEqual({ ...node, reused: true });
  });

  it.each<[string, WindowsRuntime, string]>([
    ['leads out of its folder', { ...NODE, files: { '../../../evil.txt': 'x' } }, 'link'],
    ['names a device', { ...UV, files: { 'nul.txt': 'x' } }, 'link'],
    ['has no npm', { ...NODE, files: { 'node_modules/npm/bin/npm-cli.js': null } }, 'incomplete'],
    ['has no program', { ...UV, files: { 'uv.exe': null } }, 'incomplete'],
    [
      'is another version',
      { ...UV, files: { 'uv.exe': '#!/bin/sh\necho uv 0.13.160\n' } },
      'not_runnable',
    ],
    ['does not start', { ...NODE, files: { 'node.exe': '#!/bin/sh\nexit 3\n' } }, 'not_runnable'],
  ])('L24b §5.34: nothing stays of an archive that %s', async (_, of, reason) => {
    await expect(install(of)).rejects.toMatchObject(refused('unpack', reason));
    expect(names()).toEqual([]);
    expect(existsSync(join(there.home, 'evil.txt'))).toBe(false);
  });

  it('L24b §5.34: takes no bytes but the pinned ones', async () => {
    const other = windowsRuntime({ ...UV, version: '0.13.17' });
    await expect(install(UV, other)).rejects.toMatchObject({ code: 'host.install_failed' });
    expect(names()).toEqual([]);
  });

  it('L24b §5.34: a version that no desktop names goes once it is a day old', async () => {
    await install({ ...UV, version: '0.13.15' });
    await install(UV);
    await install(NODE);
    const claim = (namespace: string, ...used: WindowsRuntime[]) =>
      installer.claimRuntimes({ ...host, namespace }, used, signal);
    expect(await claim(host.namespace, UV)).toEqual({ removed: [] });
    expect(readFileSync(at('n', host.namespace, 'runtimes'), 'utf8')).toBe('uv-0.13.16\n');
    for (const name of names()) old(name);
    expect(await claim(OTHER, NODE)).toEqual({ removed: ['uv-0.13.15'] });
    expect(await claim(OTHER, NODE, UV)).toEqual({ removed: [] });
    expect(readFileSync(at('n', OTHER, 'runtimes'), 'utf8')).toBe('node-26.15.0\nuv-0.13.16\n');
    // A desktop that leaves takes only what no other one names.
    expect(await installer.removeNamespace({ ...host, namespace: OTHER }, signal)).toEqual({
      last: false,
    });
    expect(names()).toEqual(['uv-0.13.16']);
    rmSync(at('n', 'core-version'), { force: true });
    writeFileSync(at('runtime', 'note'), '');
    expect(await installer.removeNamespace(host, signal)).toEqual({ last: true });
    expect(existsSync(at())).toBe(false);
  });
});
