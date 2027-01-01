import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { realClock } from '../../kernel';
import { createProbeRunner, createProcesses, type ProcessesModule } from '../../processes';
import { createSandbox, createSrtBackend, type LocalSandbox } from '../../sandbox';
import { resolveBundledRipgrep } from './ripgrep';
import { unpackedPath } from '../../kernel';

/**
 * Regression (CI at 9987529): the sandbox library runs ripgrep on Linux to expand deny paths and
 * refuses every wrap when it is missing, while the probe (bwrap, socat) said `active`. A user's
 * machine has no `rg` on PATH, so Koda passes the library the ripgrep it ships. This runs the
 * real library with a PATH that holds bwrap and socat but no `rg`. Skipped where they are not
 * installed or user namespaces are refused; on other platforms the library does not use ripgrep.
 */

const BINARIES = ['bwrap', 'socat', 'which', 'sh', 'bash', 'cat', 'true'];
const originalPath = process.env['PATH'] ?? '';
let t: MigratedTestDb;
let toolDir = '';
let sandbox: LocalSandbox;
let processes: ProcessesModule;
let wt = '';
let home = '';
let ready = false;

function findOnPath(name: string): string | null {
  for (const dir of originalPath.split(delimiter)) {
    const candidate = join(dir, name);
    try {
      realpathSync(candidate);
      return candidate;
    } catch {
      /* next directory */
    }
  }
  return null;
}

beforeAll(async () => {
  if (process.platform !== 'linux') return;
  const found = BINARIES.map((name) => [name, findOnPath(name)] as const);
  if (found.some(([, path]) => path === null)) return;
  toolDir = mkdtempSync(join(tmpdir(), 'koda-norg-'));
  for (const [name, path] of found) if (path) symlinkSync(path, join(toolDir, name));
  process.env['PATH'] = toolDir;
  t = migratedTestDb();
  const root = realpathSync(t.dir);
  home = join(root, 'home');
  wt = join(home, 'wt');
  mkdirSync(join(wt, '.git'), { recursive: true });
  writeFileSync(join(wt, 'README.md'), 'mine');
  sandbox = createSandbox({
    platform: 'linux',
    probe: createProbeRunner(process.env),
    backend: createSrtBackend(),
    logger: t.logger,
    context: () => ({ home, dataDirs: [join(root, 'koda-data')], denylist: [] }),
    listDir: () => [],
    osRelease: () => null,
    ripgrep: resolveBundledRipgrep,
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
  ready = true;
}, 60_000);

afterAll(async () => {
  process.env['PATH'] = originalPath;
  if (!ready) return;
  await createSrtBackend().reset();
  t.close();
  rmSync(toolDir, { recursive: true, force: true });
});

describe('bundled ripgrep (L09 §5.10)', () => {
  it('maps a path inside app.asar to the unpacked copy', () => {
    const inside = join('Apps', 'Koda', 'resources', 'app.asar', 'node_modules', 'x', 'rg');
    const outside = join(
      'Apps',
      'Koda',
      'resources',
      'app.asar.unpacked',
      'node_modules',
      'x',
      'rg',
    );
    expect(unpackedPath(inside)).toBe(outside);
    expect(unpackedPath(outside)).toBe(outside);
  });

  it('the shipped ripgrep resolves', async () => {
    expect(await resolveBundledRipgrep()).toMatch(/rg(\.exe)?$/);
  });

  it('with no rg on PATH the probe is active and a sandboxed command still runs', async (ctx) => {
    if (!ready) ctx.skip();
    expect(findOnPathIn(toolDir, 'rg')).toBe(false);
    if ((await sandbox.probe()) !== 'active') {
      // bwrap present but unable to make namespaces: not this test's subject.
      expect(sandbox.reason()).toBe('userns_restricted');
      ctx.skip();
    }
    const child = await processes.spawner.spawn({
      owner: 'tool',
      runId: null,
      stepId: null,
      command: '/bin/sh',
      args: ['-c', 'cat README.md'],
      cwd: wt,
      env: { PATH: toolDir, HOME: home },
      sandboxed: true,
      // The PATH directory lives under the temp root, which the profile no longer reads by
      // default (adv-m3 guardrails #10): it is this command's read root.
      profile: { readRoots: [toolDir], writeRoots: [wt], proxyPort: 1, proxyUrl: null },
    });
    let out = '';
    child.stdout?.on('data', (c: Buffer) => (out += c.toString()));
    const exit = await child.exited;
    expect({ code: exit.exitCode, out }).toEqual({ code: 0, out: 'mine' });
  }, 60_000);
});

function findOnPathIn(dir: string, name: string): boolean {
  try {
    return realpathSync(join(dir, name)).length > 0;
  } catch {
    return false;
  }
}
