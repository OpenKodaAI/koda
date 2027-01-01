import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createSrtBackend, type SrtManager } from './srt-adapter';

/** A stand-in for the library's process-wide `SandboxManager`: records every call. */
function fakeLibrary() {
  const calls: string[] = [];
  let port: number | null = null;
  const lib = {
    getLinuxHttpSocketPath: () => undefined,
    getLinuxSocksSocketPath: () => undefined,
    initialize(config: { network: { httpProxyPort?: number } }) {
      if (port !== null) return Promise.reject(new Error('already initialized'));
      port = config.network.httpProxyPort ?? null;
      calls.push(`init:${port}`);
      return Promise.resolve();
    },
    reset() {
      calls.push(`reset:${port}`);
      port = null;
      return Promise.resolve();
    },
    wrapWithSandbox(line: string) {
      return Promise.resolve(`[${port}] ${line}`);
    },
    cleanupAfterCommand() {
      calls.push('cleanup');
    },
  } as unknown as SrtManager;
  return { lib, calls, port: () => port };
}

const fs = { denyRead: [], allowRead: [], allowWrite: [], denyWrite: [] };

describe('sandbox library adapter (N2: the library is a process singleton)', () => {
  it('a second Core in the same process re-initializes the library with its own proxy port', async () => {
    const f = fakeLibrary();
    const load = () => Promise.resolve(f.lib);
    const first = createSrtBackend(load);
    await first.initialize(4001);
    expect(await first.wrap({ commandLine: 'ls', cwd: '/', config: fs })).toBe('[4001] ls');
    // The first Core goes away without a reset (a crash in tests); the second has a new proxy.
    const second = createSrtBackend(load);
    await second.initialize(5002);
    expect(f.port()).toBe(5002);
    expect(await second.wrap({ commandLine: 'ls', cwd: '/', config: fs })).toBe('[5002] ls');
    // The stale backend no longer owns the library: it cannot wrap, and its reset is a no-op.
    await expect(first.wrap({ commandLine: 'ls', cwd: '/', config: fs })).rejects.toThrow();
    await first.reset();
    expect(f.port()).toBe(5002);
    expect(f.calls).toEqual(['init:4001', 'reset:4001', 'init:5002']);
  });

  it('a Core that closes resets the library; the next one starts it afresh', async () => {
    const f = fakeLibrary();
    const load = () => Promise.resolve(f.lib);
    const first = createSrtBackend(load);
    await first.initialize(4001);
    await first.initialize(4001); // idempotent
    await first.reset();
    const second = createSrtBackend(load);
    await second.initialize(4001);
    expect(f.calls).toEqual(['init:4001', 'reset:4001', 'init:4001']);
  });

  it('concurrent initializations start the library once', async () => {
    const f = fakeLibrary();
    const backend = createSrtBackend(() => Promise.resolve(f.lib));
    await Promise.all([backend.initialize(4001), backend.initialize(4001)]);
    expect(f.calls).toEqual(['init:4001']);
  });

  it('the seccomp helper stays readable inside the sandbox, even under a denied home', async () => {
    const seen: unknown[] = [];
    const f = fakeLibrary();
    const lib = {
      ...f.lib,
      getLinuxHttpSocketPath: () => '/tmp/bridge-1.sock',
      getLinuxSocksSocketPath: () => '/tmp/bridge-1.sock',
      wrapWithSandbox(line: string, _shell: string, custom: unknown) {
        seen.push(custom);
        return Promise.resolve(line);
      },
    } as unknown as SrtManager;
    const helper = '/home/u/repo/node_modules/srt/vendor/seccomp/x64/apply-seccomp';
    const backend = createSrtBackend(
      () => Promise.resolve(lib),
      () => Promise.resolve(helper),
    );
    await backend.initialize(4001);
    const config = { ...fs, denyRead: ['/home/u'], allowRead: ['/home/u/.npm'] };
    await backend.wrap({ commandLine: 'ls', cwd: '/', config });
    expect(seen).toEqual([
      {
        filesystem: {
          denyRead: [{ path: '/home/u', literal: true }],
          allowRead: [
            '/home/u/.npm',
            '/home/u/repo/node_modules/srt/vendor/seccomp/x64',
            '/tmp/bridge-1.sock',
          ].map((path) => ({ path, literal: true })),
          allowWrite: [],
          denyWrite: [],
        },
      },
    ]);
    expect(await backend.seccompHelper?.()).toBe(helper);
    expect(config.allowRead).toEqual(['/home/u/.npm']);
  });
});

it('L09 AC 35: treats metadata paths with glob characters as literal filesystem names', async () => {
  const f = fakeLibrary();
  let received: unknown;
  const lib = {
    ...f.lib,
    wrapWithSandbox(line: string, _shell: string, custom: unknown) {
      received = custom;
      return Promise.resolve(line);
    },
  } as unknown as SrtManager;
  const backend = createSrtBackend(
    () => Promise.resolve(lib),
    () => Promise.resolve(null),
  );
  await backend.initialize(4001);
  const path = '/work/repo[1]/.git/config';
  await backend.wrap({
    commandLine: 'true',
    cwd: '/',
    config: {
      denyRead: ['/data/a?'],
      allowRead: ['/data/docs*'],
      denyWrite: [path],
      allowWrite: ['/work/repo[1]'],
    },
  });
  expect(received).toMatchObject({
    filesystem: {
      denyRead: [{ path: '/data/a?', literal: true }],
      allowRead: [{ path: '/data/docs*', literal: true }],
      denyWrite: [{ path, literal: true }],
      allowWrite: [{ path: '/work/repo[1]', literal: true }],
    },
  });
});

it('L29 AC 2: in a packaged app the seccomp helper is the file outside the archive, also for the library', async () => {
  const file = join('vendor', 'seccomp', 'x64', 'apply-seccomp');
  const outside = join('/opt/Koda/resources', 'app.asar.unpacked', file);
  const configs: unknown[] = [];
  const lib = {
    ...fakeLibrary().lib,
    initialize: (config: unknown) => Promise.resolve(void configs.push(config)),
  } as unknown as SrtManager;
  const inside = () => Promise.resolve(join('/opt/Koda/resources', 'app.asar', file));
  const backend = createSrtBackend(() => Promise.resolve(lib), inside);
  // The probe starts this one, and the library starts the same one for every command.
  await expect(backend.seccompHelper?.()).resolves.toBe(outside);
  await backend.initialize(4001);
  expect(configs).toMatchObject([{ seccomp: { applyPath: outside } }]);
});

it('leaves the search to the library where it has no helper', async () => {
  const configs: object[] = [];
  const lib = {
    ...fakeLibrary().lib,
    initialize: (config: object) => Promise.resolve(void configs.push(config)),
  } as unknown as SrtManager;
  await createSrtBackend(
    () => Promise.resolve(lib),
    () => Promise.resolve(null),
  ).initialize(4001);
  expect(configs[0]).not.toHaveProperty('seccomp');
});

it('L29 AC 2: in a packaged app a Java program gets the agent that is outside the archive', async () => {
  const file = join('vendor', 'java-proxy-agent', 'srt-proxy-agent.jar');
  const configs: unknown[] = [];
  const lib = {
    ...fakeLibrary().lib,
    initialize: (config: unknown) => Promise.resolve(void configs.push(config)),
  } as unknown as SrtManager;
  await createSrtBackend(
    () => Promise.resolve(lib),
    () => Promise.resolve(null),
    () => Promise.resolve(join('/opt/Koda/resources', 'app.asar', file)),
  ).initialize(4001);
  expect(configs).toMatchObject([
    { javaAgentJarPath: join('/opt/Koda/resources', 'app.asar.unpacked', file) },
  ]);
});
