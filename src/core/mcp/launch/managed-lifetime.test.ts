import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { create } from 'tar';
import { expect, it, vi } from 'vitest';
import { desktop, launchTestDb } from '../../../../test/fixtures/mcp-launch/testing';
import { harness } from '../../../../test/fixtures/mcp-launch/harness';
import { sha256Hex } from '../../workspace';
import { managedRuntimePin } from '../runtime-pins';
import { createRuntimeManager } from './runtime';

const posix = it.skipIf(process.platform === 'win32');
posix(
  'L15 AC 34 retries the same verified digest after a transient activation failure',
  async ({ onTestFinished }) => {
    const t = launchTestDb();
    onTestFinished(t.close);
    const dir = join(t.home, 'fixture/bin');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'node'), '#!/bin/sh\necho v26.1.0\n', { mode: 0o700 });
    const file = join(t.home, 'fixture.tgz');
    await create({ cwd: t.home, file, gzip: true }, ['fixture']);
    const bytes = await readFile(file);
    const pin = {
      ...managedRuntimePin('node', { os: 'linux', arch: 'x64' }),
      version: '26.1.0',
      sha256: sha256Hex(bytes),
      bytes: bytes.length,
    };
    const send = vi.fn(async () => new Response(new Uint8Array(bytes)));
    const deps = {
      ...t,
      env: { PATH: '' },
      transport: { send },
      preferManaged: () => true,
      stopRuntime: async () => [],
      pin: () => pin,
    };
    const m = createRuntimeManager(deps);
    t.db.conn.exec(
      "CREATE TEMP TRIGGER fail_once BEFORE INSERT ON mcp_runtimes BEGIN SELECT RAISE(ABORT, 'busy'); END",
    );
    const error = await m.install('node').catch((e: unknown) => e);
    await m.close();
    t.db.conn.exec('DROP TRIGGER fail_once');
    expect.soft(error).toMatchObject({ code: 'mcp.install_failed' });
    expect
      .soft(t.db.conn.prepare('SELECT count(*) FROM mcp_runtime_failures').pluck().get())
      .toBe(0);
    const next = createRuntimeManager(deps);
    try {
      await next.install('node');
      expect(send).toHaveBeenCalledTimes(2);
      const lease = await next.acquire('node');
      expect(lease.source).toBe('managed');
      await lease.release();
    } finally {
      await next.close();
    }
  },
);

async function managedNode(h: Awaited<ReturnType<typeof harness>>) {
  const pin = managedRuntimePin('node', h.target);
  const dir = join(h.root, 'runtime', 'node-' + pin.version);
  await mkdir(join(dir, 'bin'), { recursive: true });
  const integrity = 'sha512-' + Buffer.alloc(64, 1).toString('base64');
  const lock = {
    packages: {
      'node_modules/example': {
        version: '1.2.0',
        integrity,
        resolved: 'https://registry.npmjs.org/example/1.2.0.tgz',
      },
    },
  };
  h.env.PATH = '';
  await writeFile(
    join(dir, 'bin', 'node'),
    [
      '#!/bin/sh',
      'case "$1" in',
      '*npm-cli.js)',
      '/bin/mkdir -p node_modules/example',
      'echo \'{"bin":"index.js"}\' > node_modules/example/package.json',
      '/bin/cp "' + h.script + '" node_modules/example/index.js',
      "echo '" + JSON.stringify(lock) + "' > package-lock.json;;",
      '*) exec "' + process.execPath + '" "$@";;',
      'esac',
      '',
    ].join('\n'),
    { mode: 0o700 },
  );
  h.db.conn
    .prepare(
      "INSERT INTO mcp_runtimes(kind,version,path,sha256,consented_major,consented_at,installed_at) VALUES('node',?,?,?,?,0,0)",
    )
    .run(pin.version, dir, pin.sha256, Number(pin.version.split('.')[0]));
  h.transport.send.mockImplementation(async () =>
    Response.json({ version: '1.2.0', dist: { integrity } }),
  );
  h.locks.put.mockImplementation(async (bytes: Buffer) => {
    const id = sha256Hex(bytes);
    h.db.conn
      .prepare("INSERT INTO blobs(id,size_bytes,mime,created_at) VALUES(?,?,'application/json',0)")
      .run(id, bytes.length);
    h.locks.get.mockResolvedValue(bytes);
    return id;
  });
  const draft = {
    ...h.draft,
    launch: { kind: 'binary' as const, command: 'npx' },
    args: ['-y', 'example'],
  };
  const {
    value: { id, configHash },
  } = await h.m.createServer(draft, desktop);
  await h.m.consent({ id, configHash }, desktop);
  h.enabled(id);
  return { id, dir, draft };
}

posix(
  'L15 AC 34 drains a leased Node child during initialization before removal completes',
  async ({ onTestFinished }) => {
    const h = await harness();
    onTestFinished(h.cleanup);
    const { id, dir } = await managedNode(h);
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const connect = h.connect.getMockImplementation();
    if (!connect) throw new Error('Expected a dialer');
    h.connect.mockImplementationOnce(async (policy, endpoint) => {
      const peer = await connect(policy, endpoint);
      await gate;
      return peer;
    });
    const started = Promise.resolve(h.m.start({ id }, desktop)).catch((error: unknown) => error);
    await vi.waitFor(() => expect(h.peers).toHaveLength(1), { timeout: 5000 });
    const removed = vi.fn();
    const removal = Promise.resolve(h.m.removeRuntime({ kind: 'node' }, desktop)).then((result) => {
      removed();
      return result;
    });
    await setImmediate();
    const early = removed.mock.calls.length;
    release();
    const result = await removal;
    const server = await started;
    expect.soft(early).toBe(0);
    expect.soft(result.value.stoppedServers).toEqual([id]);
    expect.soft(server).toMatchObject({ code: 'rpc.cancelled' });
    expect.soft(h.onReady).not.toHaveBeenCalled();
    expect.soft(existsSync(dir)).toBe(false);
    expect.soft((await h.m.getServer({ id }, desktop)).status).toBe('stopped');
    expect(
      h.db.conn
        .prepare("SELECT count(*) FROM processes WHERE owner='mcp' AND ended_at IS NULL")
        .pluck()
        .get(),
    ).toBe(0);
    await expect(h.m.start({ id }, desktop)).rejects.toMatchObject({ code: 'mcp.runtime_missing' });
  },
);

posix(
  'L15 AC 34 drains an active managed draft only for its own runtime',
  async ({ onTestFinished }) => {
    const h = await harness();
    onTestFinished(h.cleanup);
    const { draft, dir } = await managedNode(h);
    const { value } = await h.m.testDraft({ draft }, desktop);
    if (!('needsConsent' in value)) throw new Error('Expected consent');
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const abort = vi.fn(() => release());
    h.listDraftTools.mockImplementationOnce(async (_peer, signal) => {
      signal.addEventListener('abort', abort, { once: true });
      await gate;
      signal.throwIfAborted();
      return [];
    });
    const draftResult = h.m.testDraft({ draft, confirmedHash: value.configHash }, desktop);
    try {
      await vi.waitFor(() => expect(h.listDraftTools).toHaveBeenCalledOnce(), { timeout: 5000 });
      await h.m.removeRuntime({ kind: 'uv' }, desktop);
      expect(abort).not.toHaveBeenCalled();
      const result = await h.m.removeRuntime({ kind: 'node' }, desktop);
      expect(abort).toHaveBeenCalledOnce();
      expect(result.value.stoppedServers).toEqual([]);
      expect(existsSync(dir)).toBe(false);
      expect((await draftResult).value).toMatchObject({
        ok: false,
        error: { code: 'rpc.cancelled' },
      });
    } finally {
      release();
      await draftResult;
    }
  },
);
