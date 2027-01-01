import { describe, expect, it } from 'vitest';
import {
  buildFsConfig,
  cacheEnv,
  HOME_TOOLCHAIN,
  SYSTEM_TOOLCHAIN,
  INSTRUCTION_PATHS,
} from './profile';
import type { SandboxProfile } from './ports';

const HOME = '/home/u';
const WT = '/home/u/src/app';
const ctx = {
  home: HOME,
  dataDirs: ['/home/u/.config/Koda', '/home/u/.config/Koda Dev'],
  denylist: ['/home/u/.ssh', '/home/u/.aws', '/etc/shadow'],
  listDir: (path: string) => (path === `${WT}/.git/modules` ? ['sub'] : []),
};
const profile: SandboxProfile = {
  readRoots: ['/home/u/src'],
  writeRoots: [WT],
  proxyPort: 4000,
  runTempDir: '/tmp/koda-run/run_1',
  cacheDir: '/tmp/koda-run/cache/wtr_1',
  gitDirs: [`${WT}/.git`],
};

describe('sandbox profile (L09 §5.10)', () => {
  it('L09 AC 26: denies the home directory and the denylist for read, reading back only toolchain and roots', () => {
    const config = buildFsConfig(profile, ctx);
    expect(config.denyRead).toEqual(
      expect.arrayContaining([
        HOME,
        '/home/u/.ssh',
        '/home/u/.aws',
        '/etc/shadow',
        ...ctx.dataDirs,
      ]),
    );
    expect(config.allowRead).toEqual(
      expect.arrayContaining(['/home/u/src', WT, '/home/u/.npm', '/home/u/.gitconfig']),
    );
    expect(config.allowRead).toHaveLength(HOME_TOOLCHAIN.length + SYSTEM_TOOLCHAIN.length + 4);
    // Nothing under the denylist is read back; git credentials stay denied inside ~/.config/git.
    expect(config.allowRead.some((p) => p.startsWith('/home/u/.ssh'))).toBe(false);
    expect(config.denyRead).toContain('/home/u/.config/git/credentials');
  });

  it('L09 AC 26: an unknown mount is unreadable unless a root was explicitly granted', () => {
    const config = buildFsConfig({ ...profile, readExtra: ['/data/project'] }, ctx);
    expect(config.denyRead).toContain('/');
    expect(config.allowRead).toEqual(
      expect.arrayContaining(['/usr', '/etc', '/bin', '/opt/homebrew', '/data/project']),
    );
    for (const path of ['/', '/data', '/big-data', '/var', '/var/lib', '/opt', '/Users', '/home']) {
      expect(config.allowRead).not.toContain(path);
    }
  });

  it('L09 AC 45: writes only to the write roots, the run temp dir and the overlay cache', () => {
    const config = buildFsConfig(profile, ctx);
    expect(config.allowWrite).toEqual([WT, '/tmp/koda-run/run_1', '/tmp/koda-run/cache/wtr_1']);
    expect(config.allowWrite).not.toContain('/home/u/.npm');
    expect(config.allowWrite).not.toContain('/home/u/.m2/repository');
  });

  it('L09 AC 45: allows instruction and CI writes but protects git internals (submodules too)', () => {
    const config = buildFsConfig(profile, ctx);
    for (const p of INSTRUCTION_PATHS) expect(config.denyWrite).not.toContain(`${WT}/${p}`);
    expect(config.denyWrite).toEqual(
      expect.arrayContaining([
        `${WT}/.git/config`,
        `${WT}/.git/config.worktree`,
        `${WT}/.git/hooks`,
        `${WT}/.git/info`,
        `${WT}/.git/modules/sub/config`,
        `${WT}/.git/modules/sub/hooks`,
      ]),
    );
    // The rest of the gitdir stays writable so `git commit` works.
    expect(config.denyWrite).not.toContain(`${WT}/.git`);
    expect(config.denyWrite).not.toContain(`${WT}/.git/objects`);
  });

  it('adds sandboxReadExtra and denylistExtra', () => {
    const config = buildFsConfig(
      { ...profile, readExtra: ['/home/u/notes'], denyExtra: ['/home/u/src/secret'] },
      ctx,
    );
    expect(config.allowRead).toContain('/home/u/notes');
    expect(config.denyRead).toContain('/home/u/src/secret');
    expect(config.denyWrite).toContain('/home/u/src/secret');
  });

  it('exports the per-worktree caches through the package managers variables', () => {
    expect(cacheEnv('/c')).toEqual({
      npm_config_cache: '/c/npm',
      PIP_CACHE_DIR: '/c/pip',
      GOMODCACHE: '/c/gomod',
      CARGO_HOME: '/c/cargo',
      GRADLE_USER_HOME: '/c/gradle',
      YARN_CACHE_FOLDER: '/c/yarn',
      PNPM_STORE_DIR: '/c/pnpm',
      MAVEN_OPTS: '-Dmaven.repo.local=/c/m2',
    });
  });

  it('adv-m3 guardrails #6: git redirect files are denied (absent ones only where paths can be denied), worktrees too', () => {
    const kinds: Record<string, 'file' | 'dir'> = {
      [`${WT}/.git/commondir`]: 'file',
      [`${WT}/linked/.git`]: 'file',
    };
    const listDir = (path: string) => (path === `${WT}/.git/worktrees` ? ['linked'] : []);
    const linux = buildFsConfig(
      { ...profile, writeRoots: [WT, `${WT}/linked`] },
      { ...ctx, listDir, kind: (p) => kinds[p] ?? null },
    );
    expect(linux.denyWrite).toEqual(
      expect.arrayContaining([
        `${WT}/.git/commondir`,
        `${WT}/.git/worktrees/linked/config.worktree`,
        `${WT}/linked/.git`,
      ]),
    );
    // Linux: an absent redirect is watched instead (git cannot read the library's placeholder).
    expect(linux.denyWrite).not.toContain(`${WT}/.git/gitdir`);
    const mac = buildFsConfig(profile, { ...ctx, listDir, denyAbsent: true });
    expect(mac.denyWrite).toEqual(
      expect.arrayContaining([
        `${WT}/.git/gitdir`,
        `${WT}/.git/worktrees/linked/commondir`,
        `${WT}/.git/worktrees/linked/gitdir`,
      ]),
    );
  });

  it('adv-m3 guardrails #10: nested instruction writes stay possible and non-toolchain system directories are not readable', () => {
    const nested = buildFsConfig(profile, {
      ...ctx,
      kind: (p) => (p === '/mnt' || p === '/tmp' || p === '/run/user' ? 'dir' : null),
    });
    expect(nested.denyWrite).not.toContain(`${WT}/packages/x/CLAUDE.md`);
    expect(nested.denyRead).toEqual(expect.arrayContaining(['/mnt', '/tmp', '/run/user']));
    expect(nested.denyRead).not.toContain('/srv');
    const mac = buildFsConfig(profile, { ...ctx, denyAbsent: true });
    expect(mac.denyWrite).not.toContain(`${WT}/**/CLAUDE.md`);
  });
});
