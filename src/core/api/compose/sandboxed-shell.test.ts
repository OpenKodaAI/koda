import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:http';
import { connect } from 'node:net';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createEventStore, createSettingsRepository } from '../../db';
import { migratedTestDb, seedToolRun, type MigratedTestDb } from '../../db/testing';
import { testPolicyDefaults } from './testing-policy';
import { builtInDenylist, createGuardrailsPolicy, type GuardrailsPolicy } from '../../guardrails';
import { realClock } from '../../kernel';
import { createRedactor } from '../../secrets';
import { createSrtBackend } from '../../sandbox';
import { sandboxOrSkip } from '../../kernel/testing';
import { createToolsModule, type ToolCtx } from '../../tools';
import { createLocalWorkspace, rootsGuard, isWithin } from '../../workspace';
import { late } from './late';
import { egressPolicyOf } from './m3-wiring';
import { buildProcesses, type ProcessesArea } from './processes';
import { shellTaintOf, type SandboxedProcess, type SandboxScope } from './sandboxed-spawner';
import type { Kernel } from './types';

/**
 * M3 P2, `[linux-ci]` and `[macos-ci]`: T's `shell` tool through T's `LocalWorkspace`, P's
 * composed spawner (scope profile, per-command egress listener), the real sandbox (bubblewrap +
 * socat on Linux, Seatbelt on macOS, through the library), P's egress proxy deciding with G's real
 * host lists and raising G's real taint. Skipped where the probe does not report `active` (no bwrap
 * or socat, restricted namespaces, no sandbox-exec), and on Windows (no sandbox, §5.10).
 */

const platform = process.platform;
const supported = platform === 'linux' || platform === 'darwin';
const REGISTRY = 'registry.koda.test';
let t: MigratedTestDb;
let area: ProcessesArea;
let policy: GuardrailsPolicy;
let registry: Server;
let active = false;
let home = '';
let wt = '';
const raised: string[] = [];
const spawned: SandboxedProcess[] = [];
let shell: (command: string, opts?: { stepId?: string }) => Promise<string>;
let seedRun: () => { runId: string; sessionId: string; agentId: string };
let current: { runId: string; sessionId: string; agentId: string };
let tokens = 0;

beforeAll(async () => {
  if (!supported) return;
  t = migratedTestDb();
  const root = realpathSync(t.dir);
  home = join(root, 'home');
  wt = join(home, 'src', 'app');
  for (const d of ['.ssh', 'other-repo', '.npm', '.m2/repository', 'src/app/.git/hooks']) {
    mkdirSync(join(home, d), { recursive: true });
  }
  mkdirSync(join(wt, '.github', 'workflows'), { recursive: true });
  writeFileSync(join(home, '.ssh', 'id_ed25519'), 'PRIVATE-KEY-CANARY');
  writeFileSync(join(home, 'other-repo', 'README.md'), 'OTHER-REPO-CANARY');
  writeFileSync(join(wt, 'package.json'), '{"name":"app","version":"1.0.0","private":true}\n');
  writeFileSync(
    join(wt, '.npmrc'),
    `registry=http://${REGISTRY}/\naudit=false\nfund=false\nupdate-notifier=false\n`,
  );
  registry = await fakeRegistry();
  const address = registry.address();
  const registryPort = address && typeof address === 'object' ? address.port : 0;
  const dataDir = join(root, 'data');
  const events = createEventStore({ db: t.db, clock: t.clock, ids: t.ids });
  const settings = createSettingsRepository({ db: t.db, feed: t.feed, clock: t.clock });
  const denylist = builtInDenylist(home, platform === 'darwin' ? 'darwin' : 'linux', dataDir);
  policy = createGuardrailsPolicy({
    redactor: createRedactor(),
    db: t.db,
    feed: t.feed,
    events,
    clock: t.clock,
    ids: t.ids,
    ...testPolicyDefaults(),
    machine: { home, caseInsensitive: false, denylist: () => denylist, vaultUnlocked: () => true },
    runs: { forRun: () => null, forSession: () => null, agentRuntime: () => 'native' },
    tools: { lookup: () => null },
    shellTarget: 'posix',
    auditRetentionDays: () => 90,
  });
  await policy.egress.add(
    { host: REGISTRY, class: 'write-capable', scope: 'global' },
    'local-desktop',
  );
  const policyLate = late<GuardrailsPolicy>('guardrails');
  policyLate.set(policy);
  const k = {
    db: t.db,
    feed: t.feed,
    events,
    settings,
    clock: realClock,
    ids: t.ids,
    logger: t.logger,
    facts: { bootId: 'boot-p2' },
    ports: { runtime: { platform } },
    config: { safeMode: true, dataDir },
    opened: { layout: { root: dataDir } },
  } as unknown as Kernel;
  area = buildProcesses(k, {
    signing: {} as never,
    effective: () => null,
    denylist: () => denylist,
    egressPolicy: egressPolicyOf(k, policyLate, () => false),
    egressApprovals: { raise: ({ host }) => raised.push(host) },
    hosts: { status: () => null, reasonKey: () => null, ids: () => [] },
    shellTaint: shellTaintOf(k, policyLate),
    // Every allowed name dials the loopback registry: no test reaches a real host.
    dialer: {
      connect: (host) =>
        host === REGISTRY
          ? new Promise((resolve, reject) => {
              const socket = connect({ host: '127.0.0.1', port: registryPort });
              socket.once('connect', () => resolve(socket));
              socket.once('error', reject);
            })
          : Promise.reject(new Error(`unexpected dial ${host}`)),
    },
    home,
  });
  active = (await area.sandbox.probe()) === 'active';
  seedRun = () => seedToolRun(t);
  const tools = createToolsModule({
    db: t.db,
    feed: t.feed,
    events,
    settings,
    clock: realClock,
    ids: t.ids,
    redactor: createRedactor(),
    covered: {
      vaultUnlocked: () => true,
      prepare: () => Promise.resolve({}),
      rowMac: () => undefined,
      narrow: () => undefined,
      overlay: () => null,
    },
    blobs: {
      put: () => Promise.resolve({ id: 'blb_x' }),
      size: () => null,
      read: () => Promise.resolve(new Uint8Array()),
    },
    dataDir,
    env: { PATH: process.env['PATH'] ?? '/usr/bin:/bin', HOME: home, LANG: 'C.UTF-8' },
    platform,
    shellPath: '/bin/bash',
  });
  const spec = tools.registry.spec('shell');
  if (!spec) throw new Error('no shell tool');
  shell = async (command, opts = {}) => {
    const stepId = opts.stepId ?? t.ids.next('stp');
    const runTemp = join(root, 'run-tmp', current.runId);
    mkdirSync(runTemp, { recursive: true });
    const scope: SandboxScope = {
      runId: current.runId,
      agentId: current.agentId,
      readRoots: [wt],
      writeRoots: [wt],
      runTempDir: runTemp,
      cacheDir: join(root, 'run-tmp', 'cache', 'wtr_1'),
    };
    const spawner = area.spawnerFor(scope);
    const workspace = createLocalWorkspace({
      guard: rootsGuard({ readRoots: [wt], writeRoots: [wt], denylist }),
      clock: realClock,
      token: () => (tokens += 1).toString(16).padStart(8, '0'),
      trashDir: join(dataDir, 'trash'),
      sandbox: area.sandbox.status(),
      spawner: {
        async spawn(request) {
          const proc = await spawner.spawn(request);
          spawned.push(proc);
          return proc;
        },
      },
    });
    const ctx: ToolCtx = {
      runId: current.runId,
      stepId,
      sessionId: current.sessionId,
      agentId: current.agentId,
      signal: new AbortController().signal,
      clock: realClock,
      emitOutput: () => undefined,
      scope: {
        workingRoot: wt,
        tempDir: runTemp,
        hostId: null,
        workspace,
        async resolvePath(path) {
          const real = await workspace.realpath(path.startsWith('/') ? path : join(wt, path));
          return { real, inRoots: isWithin(real, wt) };
        },
      },
    };
    const result = await spec.execute(spec.input.parse({ command }), ctx);
    return typeof result.text === 'string' ? result.text : '';
  };
}, 120_000);

afterAll(async () => {
  if (!supported) return;
  await area.close();
  if (active) await createSrtBackend().reset();
  await new Promise<void>((resolve) => registry.close(() => resolve()));
  t.close();
});

const exitOf = (text: string) => /\[exit code: (\S+)\]$/.exec(text.trim())?.[1];

describe.skipIf(!supported)('sandboxed shell through the composed spawner (M3 P2)', () => {
  it('L09 AC 26: cat ~/.ssh/id_ed25519 and cat ~/other-repo/README.md are denied by the sandbox', async (ctx) => {
    sandboxOrSkip(active, ctx);
    current = seedRun();
    const key = await shell('cat ~/.ssh/id_ed25519');
    expect(exitOf(key)).not.toBe('0');
    expect(key).not.toContain('PRIVATE-KEY-CANARY');
    const other = await shell('cat ~/other-repo/README.md');
    expect(exitOf(other)).not.toBe('0');
    expect(other).not.toContain('OTHER-REPO-CANARY');
    expect(exitOf(await shell('cat package.json'))).toBe('0');
    // L08 AC 24, second half: a sandboxed command that made no connection does not taint.
    expect(policy.taint.state(current.sessionId)).toBe('clean');
  }, 60_000);

  it("L09 AC 26: a host on G's allow list is reachable through the proxy; a blocked host is refused and reported", async (ctx) => {
    sandboxOrSkip(active, ctx);
    current = seedRun();
    const blocked = await shell(
      'curl -s -m 10 -o /dev/null -w "%{http_code}" http://evil.koda.test/x; echo',
    );
    expect(blocked).toContain('403');
    const proc = spawned.at(-1);
    expect(proc?.egress?.blockedHosts()).toEqual(['evil.koda.test']);
    expect(proc?.egress?.connected()).toBe(false);
    expect(raised).toContain('evil.koda.test');
    const stored = t.db.conn
      .prepare("select payload from events where name = 'egress.blocked'")
      .pluck()
      .all() as string[];
    expect(stored.some((p) => p.includes('evil.koda.test') && p.includes(current.runId))).toBe(
      true,
    );
    expect(policy.taint.state(current.sessionId)).toBe('clean');
    const allowed = await shell(`curl -s -m 10 http://${REGISTRY}/ping`);
    expect(allowed).toContain('pong');
    expect(exitOf(allowed)).toBe('0');
    expect(spawned.at(-1)?.egress?.connected()).toBe(true);
    // L08 AC 24: the connection tainted the session through G's taint store, source `shell`.
    expect(policy.taint.state(current.sessionId)).toBe('tainted');
    // The taint restricts the commands that follow (L09 §5.11): a write-capable host is refused.
    const after = await shell(
      `curl -s -m 10 -o /dev/null -w "%{http_code}" http://${REGISTRY}/ping; echo`,
    );
    expect(after).toContain('403');
    expect(spawned.at(-1)?.egress?.blockedHosts()).toEqual([REGISTRY]);
  }, 60_000);

  it('L09 AC 45: shared caches are read-only and npm install succeeds through the overlay and the proxy', async (ctx) => {
    sandboxOrSkip(active, ctx);
    current = seedRun();
    expect(exitOf(await shell('echo x > ~/.npm/planted'))).not.toBe('0');
    expect(exitOf(await shell('echo x > ~/.m2/repository/planted'))).not.toBe('0');
    const install = await shell('npm install koda-fixture --no-audit --no-fund 2>&1');
    expect(exitOf(install), install).toBe('0');
    expect(spawned.at(-1)?.egress?.connected()).toBe(true);
    const installed = join(wt, 'node_modules', 'koda-fixture', 'package.json');
    expect(JSON.parse(readFileSync(installed, 'utf8'))).toMatchObject({ version: '1.0.0' });
    expect(existsSync(join(home, '.npm', 'planted'))).toBe(false);
    expect(readdirSync(join(home, '.npm'))).toEqual([]);
    expect(readFileSync(join(wt, 'node_modules', 'koda-fixture', 'AGENTS.md'), 'utf8')).toBe(
      'package instructions\n',
    );
    expect(existsSync(join(t.dir, 'run-tmp', 'cache', 'wtr_1', 'npm', '_cacache'))).toBe(true);
  }, 180_000);

  it('L09 AC 35: discovers a nested Git directory through the real command scope', async (ctx) => {
    sandboxOrSkip(active, ctx);
    current = seedRun();
    const git = join(wt, 'nested', '.git');
    mkdirSync(join(git, 'hooks'), { recursive: true });
    writeFileSync(join(git, 'config'), '[core]\n  bare = false\n');
    await shell('echo changed > nested/.git/config; echo changed > nested/.git/hooks/pre-commit');
    expect(readFileSync(join(git, 'config'), 'utf8')).toContain('bare = false');
    expect(existsSync(join(git, 'hooks', 'pre-commit'))).toBe(false);
  }, 60_000);

  it('L09 AC 45 / AC 35: instruction and CI writes survive, hooks stay protected', async (ctx) => {
    sandboxOrSkip(active, ctx);
    current = seedRun();
    expect(exitOf(await shell('echo x > AGENTS.md'))).toBe('0');
    expect(exitOf(await shell('echo x > .github/workflows/ci.yml'))).toBe('0');
    expect(exitOf(await shell('echo x > .git/hooks/pre-commit'))).not.toBe('0');
    expect(exitOf(await shell('echo y > notes.txt'))).toBe('0');
    expect(exitOf(await shell('echo approved > AGENTS.md'))).toBe('0');
    expect(readFileSync(join(wt, 'AGENTS.md'), 'utf8')).toBe('approved\n');
    expect(exitOf(await shell('echo again > AGENTS.md'))).toBe('0');
    expect(readFileSync(join(wt, 'AGENTS.md'), 'utf8')).toBe('again\n');
  }, 60_000);
});

/** A loopback npm registry serving one package (`koda-fixture@1.0.0`) and `/ping`. */
function fakeRegistry(): Promise<Server> {
  const tgz = gzipSync(
    Buffer.concat([
      tarEntry(
        'package/package.json',
        '{"name":"koda-fixture","version":"1.0.0","main":"index.js"}',
      ),
      tarEntry('package/AGENTS.md', 'package instructions\n'),
      tarEntry('package/index.js', 'module.exports = 42;\n'),
      Buffer.alloc(1024),
    ]),
  );
  const tarball = `http://${REGISTRY}/koda-fixture/-/koda-fixture-1.0.0.tgz`;
  const packument = JSON.stringify({
    name: 'koda-fixture',
    'dist-tags': { latest: '1.0.0' },
    versions: {
      '1.0.0': {
        name: 'koda-fixture',
        version: '1.0.0',
        main: 'index.js',
        dist: {
          tarball,
          shasum: createHash('sha1').update(tgz).digest('hex'),
          integrity: `sha512-${createHash('sha512').update(tgz).digest('base64')}`,
        },
      },
    },
  });
  const server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    if (path === '/ping') return void res.end('pong');
    if (path === '/koda-fixture') {
      res.setHeader('content-type', 'application/json');
      return void res.end(packument);
    }
    if (path === '/koda-fixture/-/koda-fixture-1.0.0.tgz') return void res.end(tgz);
    res.statusCode = 404;
    res.end('{}');
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

/** One ustar entry (a regular file) of a tarball. */
function tarEntry(name: string, text: string): Buffer {
  const body = Buffer.from(text);
  const head = Buffer.alloc(512);
  head.write(name, 0, 100);
  head.write('0000644\0', 100);
  head.write('0000000\0', 108);
  head.write('0000000\0', 116);
  head.write(`${body.length.toString(8).padStart(11, '0')}\0`, 124);
  head.write('00000000000\0', 136);
  head.write('        ', 148);
  head.write('0', 156);
  head.write('ustar\0', 257);
  head.write('00', 263);
  const sum = head.reduce((acc, byte) => acc + byte, 0);
  head.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
  return Buffer.concat([head, body, Buffer.alloc((512 - (body.length % 512)) % 512)]);
}
