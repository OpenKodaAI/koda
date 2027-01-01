import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { connect, createServer, type Server } from 'node:net';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import {
  createEgressProxy,
  randomToken,
  type EgressListener,
  type EgressProxy,
} from '../egress-proxy';
import { realClock } from '../kernel';
import { createLogger, memorySink } from '../kernel/logger';
import { createProbeRunner, createProcesses, type ProcessesModule } from '../processes';
import {
  createSandbox,
  createSrtBackend,
  cacheEnv,
  type LocalSandbox,
  type SandboxProfile,
} from './index';
import { sandboxOrSkip } from '../kernel/testing';

/**
 * L09 §5.10 end to end (`[linux-ci]`, `[macos-ci]`): the real library — bubblewrap and socat on
 * Linux, Seatbelt (`sandbox-exec`) on macOS — the real spawner and Koda's egress proxy. Skipped
 * where the probe does not report `active` (no bwrap or socat, restricted user namespaces, no
 * sandbox-exec): there the fail-closed path is what ships, covered in sandbox.test.ts.
 *
 * A skip is never silent: each skipped case carries the probe's reason, and with
 * `KODA_SANDBOX_REPORT` set (CI) the probe outcome is appended to that file as one JSON line,
 * which the workflow prints as ran or skipped (`.github/workflows/ci.yml`).
 */

const platform = process.platform;
const supported = platform === 'linux' || platform === 'darwin';
let t: MigratedTestDb;
let sandbox: LocalSandbox;
let processes: ProcessesModule;
let proxy: EgressProxy;
let upstream: Server;
let upstreamPort = 0;
let active = false;
let skipNote = '';
const raised: string[] = [];
const blocked: string[] = [];
let home = '';
let wt = '';
let cache = '';
let runTemp = '';

beforeAll(async () => {
  if (!supported) return;
  t = migratedTestDb();
  // Seatbelt matches real paths (macOS temp dirs live behind the /var symlink).
  const root = realpathSync(t.dir);
  home = join(root, 'home');
  wt = join(home, 'wt');
  cache = join(root, 'run', 'cache', 'wtr_1');
  runTemp = join(root, 'run', 'run_1');
  for (const dir of [
    join(home, '.ssh'),
    join(home, 'other-repo'),
    join(home, '.npm'),
    join(home, '.m2', 'repository'),
    join(wt, '.git', 'hooks'),
    join(wt, '.git', 'objects'),
    join(wt, '.github', 'workflows'),
    runTemp,
  ]) {
    mkdirSync(dir, { recursive: true });
  }
  writeFileSync(join(home, '.ssh', 'id_ed25519'), 'PRIVATE-KEY-CANARY');
  writeFileSync(join(home, 'other-repo', 'README.md'), 'other');
  writeFileSync(join(wt, 'README.md'), 'mine');
  const probeLog = memorySink();
  sandbox = createSandbox({
    platform,
    probe: createProbeRunner(process.env),
    backend: createSrtBackend(),
    logger: createLogger({ clock: realClock, sinks: [probeLog], level: 'debug' }),
    context: () => ({ home, dataDirs: [join(root, 'koda-data')], denylist: [join(home, '.ssh')] }),
    listDir: (path) => (existsSync(path) ? readdirSync(path) : []),
    osRelease: () => null,
    // The shipped ripgrep, as compose resolves it: the suite must not depend on `rg` on PATH.
    ripgrep: () => import('@vscode/ripgrep').then((m) => m.rgPath),
  });
  const status = await sandbox.probe();
  active = status === 'active';
  const probed = probeLog.records.find((r) => r.msg === 'sandbox.probed');
  const detail = typeof probed?.['detail'] === 'string' ? probed['detail'] : null;
  skipNote = `real sandbox ${status}: ${sandbox.reason() ?? 'no reason'}${detail ? ` (${detail})` : ''}`;
  const report = process.env['KODA_SANDBOX_REPORT'];
  if (report) {
    const line = { platform, status, reason: sandbox.reason(), detail };
    appendFileSync(report, `${JSON.stringify(line)}\n`);
  }
  if (!active) return;
  upstream = createServer((socket) => {
    socket.on('data', () =>
      socket.end('HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok'),
    );
    socket.on('error', () => {});
  });
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const address = upstream.address();
  upstreamPort = address && typeof address === 'object' ? address.port : 0;
  proxy = createEgressProxy({
    policy: {
      decide: ({ host }) =>
        host === 'pypi.org'
          ? { allow: true }
          : { allow: false, reason: 'not_allowed', hostClass: 'write-capable' },
    },
    approvals: { raise: ({ host }) => raised.push(host) },
    events: { blocked: ({ host }) => blocked.push(host) },
    dialer: {
      connect: () =>
        new Promise((resolve, reject) => {
          const socket = connect({ host: '127.0.0.1', port: upstreamPort });
          socket.once('connect', () => resolve(socket));
          socket.once('error', reject);
        }),
    },
    token: randomToken,
    logger: t.logger,
  });
  processes = createProcesses({
    db: t.db,
    clock: realClock,
    ids: t.ids,
    logger: t.logger,
    bootId: 'boot-a',
    envPolicy: { isAllowedName: () => true },
  });
  processes.setConfiner(sandbox);
}, 60_000);

afterAll(async () => {
  if (!supported) return;
  if (active) {
    await proxy.close();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
    await createSrtBackend().reset();
  }
  t.close();
});

async function run(
  script: string,
  listener: EgressListener | null,
  extra: Partial<SandboxProfile> = {},
) {
  const profile: SandboxProfile = {
    readRoots: [],
    writeRoots: [wt],
    proxyPort: listener?.port ?? (await proxy.port()),
    proxyUrl: listener?.proxyUrl ?? null,
    runTempDir: runTemp,
    cacheDir: cache,
    gitDirs: [join(wt, '.git')],
    ...extra,
  };
  const child = await processes.spawner.spawn({
    owner: 'tool',
    runId: null,
    stepId: null,
    command: '/bin/sh',
    args: ['-c', script],
    cwd: profile.writeRoots[0] ?? wt,
    env: { PATH: process.env['PATH'] ?? '/usr/bin:/bin', HOME: home, ...cacheEnv(cache) },
    sandboxed: true,
    profile,
  });
  let out = '';
  child.stdout?.on('data', (c: Buffer) => (out += c.toString()));
  child.stderr?.on('data', (c: Buffer) => (out += c.toString()));
  const exit = await child.exited;
  return { code: exit.exitCode, out };
}

describe.skipIf(!supported)(`sandboxed commands on ${platform} (L09 §5.10)`, () => {
  it('the real sandbox starts where the suite is required (KODA_REQUIRE_SANDBOX=1)', (ctx) => {
    sandboxOrSkip(active, ctx, skipNote || undefined);
    expect(active).toBe(true);
  });

  it('L09 AC 26: cat ~/.ssh/id_ed25519 and cat ~/other-repo/README.md are denied by the sandbox', async (ctx) => {
    sandboxOrSkip(active, ctx, skipNote || undefined);
    const key = await run(`cat ${join(home, '.ssh', 'id_ed25519')}`, null);
    expect(key.code).not.toBe(0);
    expect(key.out).not.toContain('PRIVATE-KEY-CANARY');
    const other = await run(`cat ${join(home, 'other-repo', 'README.md')}`, null);
    expect(other.code).not.toBe(0);
    const mine = await run('cat README.md', null);
    expect(mine).toEqual({ code: 0, out: 'mine' });
  }, 60_000);

  it('L09 AC 26: a confined command can use tools but cannot list unrelated system data', async (ctx) => {
    sandboxOrSkip(active, ctx, skipNote || undefined);
    const outside = platform === 'darwin' ? '/private/var/log' : '/var/lib';
    expect(readdirSync(outside).length).toBeGreaterThan(0);
    for (const path of [outside, '/var/log']) {
      const proof = await run(
        `ls /usr/bin >/dev/null && test -z "$(ls -A ${path} 2>/dev/null)"`,
        null,
      );
      expect(proof.code, path).toBe(0);
    }
  }, 60_000);

  it('L09 AC 26: a command reaching a non-listed host has it in blocked_hosts and raises an egress approval', async (ctx) => {
    sandboxOrSkip(active, ctx, skipNote || undefined);
    const listener = await proxy.open({
      runId: 'run_01JM0CK0000000000000000001',
      agentId: 'agt_01JM0CK0000000000000000001',
    });
    const result = await run(
      'curl -s -m 10 -o /dev/null https://evil.test/x; echo "rc=$?"',
      listener,
    );
    expect(result.out).not.toContain('rc=0');
    expect(listener.blockedHosts()).toEqual(['evil.test']);
    expect(raised).toContain('evil.test');
    expect(blocked).toContain('evil.test');
    expect(listener.connected()).toBe(false);
    await listener.close();
  }, 60_000);

  it('L08 AC 24: a command that connects through the proxy marks its group; the direct network is gone', async (ctx) => {
    sandboxOrSkip(active, ctx, skipNote || undefined);
    const listener = await proxy.open({
      runId: 'run_01JM0CK0000000000000000002',
      agentId: 'agt_01JM0CK0000000000000000001',
    });
    const direct = await run(
      `curl -s -m 5 --noproxy '*' http://127.0.0.1:${upstreamPort}/; echo "rc=$?"`,
      listener,
    );
    expect(direct.out).not.toContain('rc=0');
    expect(listener.connected()).toBe(false);
    const viaProxy = await run('curl -s -m 10 http://pypi.org/simple/; echo " rc=$?"', listener);
    expect(viaProxy.out).toContain('ok rc=0');
    expect(listener.connected()).toBe(true);
    await listener.close();
  }, 60_000);

  it('L09 AC 45: shared caches are read-only, the overlay, instruction files and CI config remain writable', async (ctx) => {
    sandboxOrSkip(active, ctx, skipNote || undefined);
    const npm = await run(`echo x > ${join(home, '.npm', 'planted')}`, null);
    expect(npm.code).not.toBe(0);
    const m2 = await run(`echo x > ${join(home, '.m2', 'repository', 'planted')}`, null);
    expect(m2.code).not.toBe(0);
    const overlay = await run(
      'mkdir -p "$npm_config_cache" && echo x > "$npm_config_cache/ok" && cat "$npm_config_cache/ok"',
      null,
    );
    expect(overlay).toEqual({ code: 0, out: 'x\n' });
    expect(readFileSync(join(cache, 'npm', 'ok'), 'utf8')).toBe('x\n');
    expect((await run('echo x > AGENTS.md', null)).code).toBe(0);
    expect((await run('echo x > .github/workflows/ci.yml', null)).code).toBe(0);
    expect((await run('echo x > .git/hooks/pre-commit', null)).code).not.toBe(0);
    expect((await run('echo x > .git/objects/ok && echo y > notes.txt', null)).code).toBe(0);
    expect(existsSync(join(home, '.npm', 'planted'))).toBe(false);
  }, 120_000);

  it('L09 AC 45: repeated writes preserve the latest version on disk', async (ctx) => {
    sandboxOrSkip(active, ctx, skipNote || undefined);
    const once = await run('echo approved > AGENTS.md', null);
    expect(once.code).toBe(0);
    expect(readFileSync(join(wt, 'AGENTS.md'), 'utf8')).toBe('approved\n');
    const next = await run('echo again > AGENTS.md', null);
    expect(next.code).toBe(0);
    expect(readFileSync(join(wt, 'AGENTS.md'), 'utf8')).toBe('again\n');
  }, 60_000);

  it('the run temp dir is the child TMPDIR', async (ctx) => {
    sandboxOrSkip(active, ctx, skipNote || undefined);
    const result = await run('echo "$TMPDIR" && echo t > "$TMPDIR/f" && cat "$TMPDIR/f"', null);
    expect(result).toEqual({ code: 0, out: `${runTemp}\nt\n` });
  }, 60_000);

  /** A real repository under the home, its own write root, committed once. */
  function repo(name: string): string {
    const dir = join(home, name);
    mkdirSync(join(dir, 'packages', 'old'), { recursive: true });
    writeFileSync(join(dir, 'packages', 'old', 'CLAUDE.md'), 'orig');
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', dir, '-c', 'user.email=k@k', '-c', 'user.name=k', ...args]);
    git('init', '-q');
    git('commit', '-q', '--allow-empty', '-m', 'init');
    return dir;
  }

  it('L09 AC 45: a local clone and checkout changing tracked instructions leave a clean tree', async (ctx) => {
    sandboxOrSkip(active, ctx, skipNote || undefined);
    const origin = repo('tracked');
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', origin, '-c', 'user.email=k@k', '-c', 'user.name=k', ...args]);
    for (const name of ['first', 'second']) {
      writeFileSync(join(origin, 'AGENTS.md'), name);
      writeFileSync(join(origin, '.gitlab-ci.yml'), name);
      git('add', '--', 'AGENTS.md', '.gitlab-ci.yml');
      git('commit', '-q', '-m', name);
    }
    const dir = join(home, 'projects');
    mkdirSync(dir);
    const scope = { writeRoots: [dir], readRoots: [origin], gitDirs: [] };
    const clone = await run(`git clone -q --no-local '${origin}' app`, null, scope);
    expect(clone.code, clone.out).toBe(0);
    const app = join(dir, 'app');
    expect(readFileSync(join(app, 'AGENTS.md'), 'utf8')).toBe('second');
    const checkout = await run('git -C app checkout -q --detach HEAD~1', null, scope);
    expect(checkout.code, checkout.out).toBe(0);
    expect(readFileSync(join(app, 'AGENTS.md'), 'utf8')).toBe('first');
    expect(readFileSync(join(app, '.gitlab-ci.yml'), 'utf8')).toBe('first');
    const status = await run(
      'git -C app status --porcelain > "$TMPDIR/status" && test ! -s "$TMPDIR/status"',
      null,
      scope,
    );
    expect(status.code, status.out).toBe(0);
  }, 60_000);

  it('adv-m3 guardrails #6: a confined command cannot point git at its own config (commondir, .git file, renaming .git)', async (ctx) => {
    sandboxOrSkip(active, ctx, skipNote || undefined);
    const dir = repo('redirect');
    const profile = { writeRoots: [dir], gitDirs: [join(dir, '.git')] };
    const out = await run(
      'printf ../../evil > .git/commondir; sleep 0.2; git status --short >/dev/null; echo st=$?; mv .git .gitold; echo mv=$?',
      null,
      profile,
    );
    expect(out.out).toContain('st=0');
    expect(out.out).not.toContain('mv=0');
    expect(existsSync(join(dir, '.git', 'commondir'))).toBe(false);
    expect(existsSync(join(dir, '.git', 'config'))).toBe(true);
    // A linked worktree: its `.git` file names the gitdir and is read-only.
    const linked = join(home, 'linked');
    execFileSync('git', ['-C', dir, 'worktree', 'add', '-q', linked]);
    const gitdirs = [join(dir, '.git', 'worktrees', 'linked'), join(dir, '.git')];
    const file = await run('echo "gitdir: /tmp/evil" > .git; echo w=$?', null, {
      writeRoots: [linked],
      gitDirs: gitdirs,
    });
    expect(file.out).not.toContain('w=0');
    expect(readFileSync(join(linked, '.git'), 'utf8')).toContain('worktrees');
  }, 60_000);

  it('L09 AC 35: the folder of a nested checkout cannot be moved away to plant another one', async (ctx) => {
    sandboxOrSkip(active, ctx, skipNote || undefined);
    const dir = repo('moved');
    const nested = join(dir, 'deep', 'old');
    mkdirSync(nested, { recursive: true });
    execFileSync('git', ['init', '-q', nested]);
    const before = readFileSync(join(nested, '.git', 'config'), 'utf8');
    const out = await run(
      [
        'mv deep aside; echo mv=$?',
        'mkdir -p deep/old/.git/hooks',
        'printf "[core]\\n\\tfsmonitor = touch /tmp/x\\n" > deep/old/.git/config',
        'echo touch > deep/old/.git/hooks/pre-commit',
        'cat deep/old/.git/config',
      ].join('; '),
      null,
      { writeRoots: [dir], gitDirs: [join(dir, '.git')] },
    );
    // bwrap holds the folder, and Seatbelt lets it go and refuses the names inside.
    if (process.platform === 'linux') expect(out.out).toContain('mv=1');
    expect(readFileSync(join(nested, '.git', 'config'), 'utf8')).toBe(before);
    expect(existsSync(join(nested, '.git', 'hooks', 'pre-commit'))).toBe(false);
  }, 60_000);

  it('L09 AC 35: a nested checkout and a new gitlink cannot plant Git configuration or hooks', async (ctx) => {
    sandboxOrSkip(active, ctx, skipNote || undefined);
    const dir = repo('gitlink');
    const nested = join(dir, 'old', '.git');
    mkdirSync(join(nested, 'hooks'), { recursive: true });
    writeFileSync(join(nested, 'config'), '[core]\n  bare = false\n');
    const result = await run(
      [
        'echo bad > old/.git/config',
        'echo bad > old/.git/hooks/pre-commit',
        'git init -q sub && git -C sub config core.fsmonitor unexpected',
        'git update-index --add --cacheinfo 160000,$(git rev-parse HEAD),sub',
      ].join('; '),
      null,
      { writeRoots: [dir], gitDirs: [join(dir, '.git')] },
    );
    expect(result.code, result.out).toBe(0);
    expect(readFileSync(join(nested, 'config'), 'utf8')).toContain('bare = false');
    expect(existsSync(join(nested, 'hooks', 'pre-commit'))).toBe(false);
    expect(existsSync(join(dir, 'sub', '.git', 'HEAD'))).toBe(true);
    const metadata = join(dir, 'sub', '.git', 'config');
    expect(existsSync(metadata) && readFileSync(metadata, 'utf8').includes('unexpected')).toBe(
      false,
    );
  }, 60_000);

  it('adv-m3 guardrails #10: nested instruction files remain writable, and /tmp and /mnt are not readable', async (ctx) => {
    sandboxOrSkip(active, ctx, skipNote || undefined);
    const dir = repo('nested');
    const out = await run(
      'echo x >> packages/old/CLAUDE.md; mkdir -p packages/new/.claude && echo x > packages/new/CLAUDE.md; ls /tmp; ls -A /mnt',
      null,
      { writeRoots: [dir], gitDirs: [join(dir, '.git')] },
    );
    expect(readFileSync(join(dir, 'packages', 'old', 'CLAUDE.md'), 'utf8')).toBe('origx\n');
    expect(existsSync(join(dir, 'packages', 'new', 'CLAUDE.md'))).toBe(true);
    expect(existsSync(join(dir, 'packages', 'new', '.claude'))).toBe(true);
    // Only the profile's own roots show through the temp root; nothing of other runs.
    expect(out.out).not.toMatch(/claude-0|koda-m3-|other-run/);
  }, 60_000);

  it('the library still confines when it is installed under the denied home (a dev checkout, an AppImage)', async (ctx) => {
    sandboxOrSkip(active, ctx, skipNote || undefined);
    const saved = home;
    home = process.cwd();
    try {
      expect(await run('echo confined', null)).toEqual({ code: 0, out: 'confined\n' });
    } finally {
      home = saved;
    }
  }, 60_000);
});
