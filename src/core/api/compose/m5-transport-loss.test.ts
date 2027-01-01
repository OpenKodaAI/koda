import { Client } from '@modelcontextprotocol/client';
import { writeFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, it, vi, onTestFinished } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import * as launch from '../../mcp';
import { desktopFixture } from './m4-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));

async function supervised() {
  const t = await desktop();
  const { mcp } = t.client;
  const open = Client.prototype.connect;
  const connect = vi.spyOn(Client.prototype, 'connect');
  onTestFinished(() => connect.mockRestore());
  const script = join(t.home, 'disconnect.mjs');
  const fixture = pathToFileURL(await realpath('test/fixtures/mcp-launch/platform-server.mjs'));
  await writeFile(
    script,
    [
      "import { existsSync } from 'node:fs';",
      'await import(' + JSON.stringify(fixture.href) + ');',
      "if (existsSync(new URL('hold', import.meta.url))) {",
      "const watch = setInterval(() => { if (existsSync(new URL('release', import.meta.url))) clearInterval(watch); }, 10);",
      '}',
    ].join('\n'),
  );
  const {
    value: { id, configHash },
  } = await mcp.createServer({
    name: 'disconnect',
    transport: 'stdio',
    scope: { kind: 'workspace' },
    launch: { kind: 'binary', command: process.execPath },
    args: [script],
    cwd: t.home,
  });
  await mcp.consent({ id, configHash });
  const status = async () => (await mcp.getServer({ id })).status;
  const count = (live: boolean) =>
    t.db
      .prepare(
        "SELECT count(*) FROM processes WHERE owner='mcp'" + (live ? ' AND ended_at IS NULL' : ''),
      )
      .pluck()
      .get();
  return { t, mcp, id, connect, count, status, open };
}

it('L15 AC 6 invalidates the disconnected SDK peer before child exit and retries only once', async () => {
  const { t, mcp, id, connect, count, status } = await supervised();
  await writeFile(join(t.home, 'hold'), '');
  try {
    const { value: preview } = await mcp.previewTools({ id });
    await mcp.setEnabled({ id, enabled: true, toolsHash: preview.toolsHash });
    expect(await status()).toBe('running');
    const pipe = connect.mock.calls.at(-1)?.[0];
    if (!pipe) throw new Error('Expected a supervised transport');
    await pipe.close();
    expect(count(true)).toBe(1);
    expect(await status()).toBe('error');
    t.clock.advance(1200);
    expect(await status()).toBe('error');
    expect(count(false)).toBe(1);
  } finally {
    await writeFile(join(t.home, 'release'), '');
  }
  await expect.poll(status, { timeout: 5000 }).toBe('running');
  expect(count(false)).toBe(2);
  await mcp.stop({ id });
  t.clock.advance(60000);
  expect(await status()).toBe('stopped');
  expect(count(false)).toBe(2);
});

it('L15 §4.2 rejects a peer lost during initial discovery and recovers exactly once', async () => {
  const launcher = vi.spyOn(launch, 'createMcpLauncher');
  onTestFinished(() => launcher.mockRestore());
  const { t, mcp, id, connect, count, status, open } = await supervised();
  const bus = launcher.mock.calls[0]?.[0].domainBus;
  if (!bus) throw new Error('Missing launcher');
  const started = vi.fn();
  onTestFinished(bus.on('mcp.server_started', started));
  const {
    value: { toolsHash },
  } = await mcp.previewTools({ id });
  await mcp.setEnabled({ id, enabled: true, toolsHash });
  await mcp.stop({ id });
  expect(started).toHaveBeenCalledTimes(1);
  await writeFile(join(t.home, 'hold'), '');

  let lost = false;
  connect.mockImplementationOnce(async function (this: Client, pipe, options) {
    await open.call(this, pipe, options);
    const send = pipe.send.bind(pipe);
    vi.spyOn(pipe, 'send').mockImplementation(async (message, opts) => {
      if ('method' in message && message.method === 'tools/list') {
        await pipe.close();
        lost = true;
      } else await send(message, opts);
    });
  });
  const start = mcp.start({ id }).catch((error: unknown) => error);
  try {
    await expect.poll(() => lost, { timeout: 5000 }).toBe(true);
    expect(count(true)).toBe(1);
    expect(started).toHaveBeenCalledTimes(1);
  } finally {
    await writeFile(join(t.home, 'release'), '');
  }
  expect(await start).toMatchObject({ code: 'mcp.spawn_failed' });
  expect(started).toHaveBeenCalledTimes(1);
  expect(await status()).toBe('error');
  t.clock.advance(1200);
  await expect.poll(status, { timeout: 5000 }).toBe('running');
  t.clock.advance(5000);
  expect(started).toHaveBeenCalledTimes(2);
  expect(connect).toHaveBeenCalledTimes(3);
  expect((await mcp.listTools({ serverId: id })).tools.map((tool) => tool.name)).toEqual([
    'inspect',
  ]);
});

it('L15 §5.14 gives initial discovery its own 15 seconds after a slow handshake', async () => {
  const { t, mcp, id, connect, open } = await supervised();
  const {
    value: { toolsHash },
  } = await mcp.previewTools({ id });
  await mcp.setEnabled({ id, enabled: true, toolsHash });
  await mcp.stop({ id });
  const { clock } = t;
  connect.mockImplementation(async function (this: Client, pipe, options) {
    await open.call(this, pipe, options);
    clock.advance(29_999);
  });
  const listTools = Client.prototype.listTools;
  let duration = 14_999;
  const list = vi.spyOn(Client.prototype, 'listTools').mockImplementation(async function (
    this: Client,
    ...args
  ) {
    const tools = await listTools.apply(this, args);
    clock.advance(duration);
    return tools;
  });
  onTestFinished(() => list.mockRestore());
  expect
    .soft(await mcp.start({ id }).catch((error: unknown) => error))
    .toMatchObject({ value: { status: 'running', toolCount: 1 } });
  await mcp.stop({ id });
  duration = 15_000;
  await expect(mcp.start({ id })).rejects.toMatchObject({ code: 'mcp.tool_timeout' });
});
