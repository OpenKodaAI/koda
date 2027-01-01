import { existsSync } from 'node:fs';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { create } from 'tar';
import { expect, it, onTestFinished, vi } from 'vitest';
import type { McpRuntimeEvent } from '@koda/contracts/entities/connection-flows';
import { toKodaError } from '@koda/contracts/errors';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { createLogger } from '../../kernel';
import * as launch from '../../mcp';
import { createProcesses } from '../../processes';
import { createConnectionTransport } from '../../provider-net';
import { isNeverPassed } from '../../secrets';
import { desktopFixture, digest } from './m4-fixture';
import { checkMcpEnvironment } from './m5-platform';

const kind = 'node';
const version = '1.2.0';
const integrity = 'sha512-' + Buffer.alloc(64, 1).toString('base64');
const cli = 'lib/node_modules/npm/bin/npm-cli.js';

async function archive(home: string, release: string) {
  const root = join(home, 'fixture');
  const peer = pathToFileURL(await realpath('test/fixtures/mcp-launch/platform-server.mjs'));
  const lock = {
    packages: {
      'node_modules/example': {
        version,
        integrity,
        resolved: 'https://registry.npmjs.org/example/1.2.0.tgz',
      },
    },
  };
  const node = [
    '#!/bin/sh',
    'if [ "$1" = "--version" ]; then echo v' + release + '; exit 0; fi',
    "exec '" + process.execPath.replaceAll("'", "'\\''") + '\' "$@"',
    '',
  ].join('\n');
  const entry = 'import(' + JSON.stringify(peer.href) + ');';
  const npm = [
    "const fs = require('node:fs');",
    "fs.mkdirSync('node_modules/example', { recursive: true });",
    "fs.writeFileSync('node_modules/example/package.json', JSON.stringify({ bin: 'index.js' }));",
    "fs.writeFileSync('node_modules/example/index.js', " + JSON.stringify(entry) + ');',
    "fs.writeFileSync('package-lock.json', JSON.stringify(" + JSON.stringify(lock) + '));',
  ].join('\n');
  await mkdir(join(root, 'bin'), { recursive: true });
  await mkdir(dirname(join(root, cli)), { recursive: true });
  await writeFile(join(root, 'bin/node'), node, { mode: 0o700 });
  await writeFile(join(root, cli), npm);
  const file = join(home, 'fixture.tgz');
  await create({ cwd: home, file, gzip: true }, ['fixture']);
  return { bytes: await readFile(file), node };
}

// The desktop test hook refuses package helpers. Only the two fixture commands may run here.
// The SDK peer still goes through the composed platform spawner.
function fixtureProcesses(d: launch.McpLauncherDeps, directory: string, node: string) {
  const { spawner } = createProcesses({
    ...d,
    bootId: d.ids.ulid(),
    logger: createLogger({ clock: d.clock, sinks: [] }),
    envPolicy: { isAllowedName: (name) => !isNeverPassed(name.toUpperCase()) },
  });
  const spawn = d.mcpSpawner.spawn.bind(d.mcpSpawner);
  const calls = vi.spyOn(d.mcpSpawner, 'spawn').mockImplementation(async (request) => {
    checkMcpEnvironment(request, process.platform);
    expect(request.env).not.toHaveProperty('ELECTRON_RUN_AS_NODE');
    if (request.stdin !== 'ignore') return spawn(request);
    const { command, args } = request;
    if (args[0] === '--version') {
      expect(command.startsWith(directory + '.tmp-')).toBe(true);
      expect(command).toBe(join(request.cwd, 'bin/node'));
      expect(args).toEqual(['--version']);
    } else {
      expect(command).toBe(join(directory, 'bin/node'));
      expect(args[0]).toBe(join(directory, cli));
      expect(args[1]).toMatch(/^(install|ci)$/);
      expect(args).toContain('--ignore-scripts');
    }
    expect(await readFile(command, 'utf8')).toBe(node);
    return spawner.spawn(request);
  });
  onTestFinished(() => calls.mockRestore());
  return calls;
}

async function fixture() {
  const provider = await startFakeProviderServer([...defaultRoutes]);
  const hook = vi.spyOn(launch, 'createMcpLauncher');
  onTestFinished(() => hook.mockRestore());
  const t = await desktopFixture(async () => provider)();
  const d = hook.mock.calls[0]?.[0];
  if (!d) throw new Error('Missing launcher');
  expect(d.env.PATH).toBe('');
  const pin = launch.managedRuntimePin(kind, d.target);
  const { bytes, node } = await archive(t.home, pin.version);
  const prior = { ...pin };
  onTestFinished(() => {
    Object.assign(pin, prior);
  });
  Object.assign(pin, { bytes: bytes.length, sha256: digest(bytes) });
  const response = { status: 200, body: bytes };
  provider.script('GET', '/node.tgz', response, response);
  const loopback = createConnectionTransport({ clock: d.clock });
  onTestFinished(() => loopback.close());
  const transport = vi.spyOn(d.transport, 'send').mockImplementation(async (request, policy) => {
    if (policy.kind === 'runtime' && request.url === pin.url && policy.maxBytes === bytes.length)
      return loopback.send(new Request(provider.url + '/node.tgz', { signal: request.signal }), {
        kind: 'mcp',
        origin: new URL(provider.url).origin,
      });
    if (
      policy.kind === 'registry' &&
      request.url === 'https://registry.npmjs.org/example/' + version
    )
      return Response.json({ version, dist: { integrity } });
    throw new Error('Unexpected runtime or registry request');
  });
  onTestFinished(() => transport.mockRestore());
  const directory = join(d.root, 'runtime', 'node-' + pin.version);
  const processes = fixtureProcesses(d, directory, node);
  const { mcp } = t.client;
  const runtime = async () => (await mcp.listRuntimes({})).find((row) => row.kind === kind);
  const downloads = () => provider.requests.filter((r) => r.path === '/node.tgz');
  const command = join(directory, 'bin/node');
  async function install() {
    const { value } = await mcp.installRuntime({ kind });
    const events: McpRuntimeEvent[] = [];
    for await (const frame of await mcp.runtimeJob(value))
      if (frame.type === 'items') events.push(...frame.items);
    expect(events).toMatchObject([
      { step: 'download', done: false },
      { step: 'verify', done: false },
      { step: 'unpack', done: false },
      { step: 'check', done: false },
      { step: 'check', pct: 100, done: true },
    ]);
    expect(events.at(-1)?.error).toBeUndefined();
    expect(await runtime()).toMatchObject({
      source: 'managed',
      path: command,
      version: pin.version,
    });
  }
  return { mcp, runtime, downloads, install, processes, command, clock: t.clock, dialer: d.dialer };
}

it.skipIf(process.platform === 'win32')(
  'L15 AC 26: an npm server requires the downloaded managed Node when PATH is empty',
  async () => {
    const { mcp, runtime, downloads, install, processes, command } = await fixture();
    const missing = {
      code: 'mcp.runtime_missing',
      messageRef: { params: { tool: 'node', offerManaged: 'true' } },
    };
    const createServer = () =>
      mcp.createServer({
        name: 'sample',
        scope: { kind: 'workspace' },
        transport: 'stdio',
        launch: { kind: 'npm', name: 'example', version },
      });
    expect(await runtime()).toMatchObject({ source: 'none' });
    expect(await createServer().catch(toKodaError)).toMatchObject(missing);
    expect(processes).not.toHaveBeenCalled();
    expect(downloads()).toHaveLength(0);
    await install();
    const {
      value: { id, configHash },
    } = await createServer();
    expect(processes.mock.calls.at(-1)?.[0]).toMatchObject({ command, stdin: 'ignore' });
    await mcp.consent({ id, configHash });
    const {
      value: { toolsHash },
    } = await mcp.previewTools({ id });
    await mcp.setEnabled({ id, enabled: true, toolsHash });
    expect(await mcp.getServer({ id })).toMatchObject({ status: 'running', toolCount: 1 });

    expect((await mcp.removeRuntime({ kind })).value.stoppedServers).toEqual([id]);
    expect(existsSync(command)).toBe(false);
    expect(await runtime()).toMatchObject({ source: 'none' });
    processes.mockClear();
    expect(await mcp.start({ id }).catch(toKodaError)).toMatchObject(missing);
    expect(processes).not.toHaveBeenCalled();
    expect(downloads()).toHaveLength(1);

    await install();
    expect(downloads()).toHaveLength(2);
    await mcp.start({ id });
    expect(await mcp.getServer({ id })).toMatchObject({ status: 'running', toolCount: 1 });
    const child = processes.mock.calls.at(-1)?.[0];
    expect(child?.command).toBe(command);
    expect(child?.env.PATH).toBe(dirname(command));
    expect(child?.args[0]).toMatch(/\/node_modules\/example\/index\.js$/);
  },
);

it.skipIf(process.platform === 'win32')(
  'L15 §4.2 gives only the first package handshake 60 seconds',
  async () => {
    const { mcp, install, clock, dialer } = await fixture();
    await install();
    const {
      value: { id, configHash },
    } = await mcp.createServer({
      name: 'timing',
      scope: { kind: 'workspace' },
      transport: 'stdio',
      launch: { kind: 'npm', name: 'example', version },
    });
    await mcp.consent({ id, configHash });
    const connect = dialer.connect.bind(dialer);
    let elapsed = 59_999;
    const handshake = vi.spyOn(dialer, 'connect').mockImplementation(async (...args) => {
      const peer = await connect(...args);
      clock.advance(elapsed);
      return peer;
    });
    onTestFinished(() => handshake.mockRestore());
    const {
      value: { toolsHash },
    } = await mcp.previewTools({ id });
    await mcp.setEnabled({ id, enabled: true, toolsHash });
    await mcp.stop({ id });
    elapsed = 30_000;
    expect
      .soft(await mcp.start({ id }).catch(toKodaError))
      .toMatchObject({ code: 'mcp.initialize_timeout' });
    await mcp.stop({ id });
    elapsed = 29_999;
    expect((await mcp.start({ id })).value.status).toBe('running');
  },
);
