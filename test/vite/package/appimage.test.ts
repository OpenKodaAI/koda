import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

/** The script that starts the AppImage: electron-builder writes it, and `patches/` changes it (R5659). */
const builder = createRequire(createRequire(import.meta.url).resolve('electron-builder'));
const { generateAppRunScript } = builder(
  'app-builder-lib/out/targets/appimage/appImageUtil.js',
) as {
  generateAppRunScript(config: Record<string, string>): string;
};

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

interface System {
  /** `kernel.apparmor_restrict_unprivileged_userns`. Undefined: a system without it. */
  restricted?: '0' | '1';
  label?: string;
  unshare?: 'works' | 'refused';
  root?: boolean;
}

/** What Koda is started with. Programs beside the script are found first, and stand for the system. */
function startedWith(system: System, ...args: string[]): string[] {
  const folder = mkdtempSync(join(tmpdir(), 'koda-apprun-'));
  folders.push(folder);
  const program = (name: string, text: string) => {
    writeFileSync(join(folder, name), `#!/bin/bash\n${text}\n`);
    chmodSync(join(folder, name), 0o755);
  };
  program('koda', 'printf "%s\\n" "$@"');
  program('id', `echo ${system.root ? 0 : 1000}`);
  program(
    'cat',
    `case "$1" in
      */apparmor_restrict_unprivileged_userns) ${system.restricted ? `echo ${system.restricted}` : 'exit 1'} ;;
      */attr/current) echo '${system.label ?? 'unconfined'}' ;;
    esac`,
  );
  program('unshare', system.unshare === 'refused' ? 'exit 1' : 'exit 0');
  writeFileSync(join(folder, 'AppRun'), generateAppRunScript({ ExecutableName: 'koda' }));
  const done = spawnSync('bash', [join(folder, 'AppRun'), ...args], {
    env: { PATH: process.env['PATH'], HOME: folder },
    encoding: 'utf8',
  });
  expect(done.stderr).toBe('');
  return done.stdout.split('\n').filter(Boolean);
}

const BARE = ['--no-sandbox', '--koda-no-sandbox'];

describe.runIf(process.platform === 'linux')('L29 §5.1: the AppImage and user namespaces', () => {
  it.each<[string, System, string[]]>([
    ['a system without the restriction', {}, []],
    ['Ubuntu without a profile', { restricted: '1' }, BARE],
    [
      'Ubuntu where `unshare` has a profile of its own',
      { restricted: '1', unshare: 'works' },
      BARE,
    ],
    ['Ubuntu with a profile', { restricted: '1', label: 'dev.koda.appimage (unconfined)' }, []],
    ['Ubuntu with the restriction off', { restricted: '0' }, []],
    ['a kernel that gives none', { unshare: 'refused' }, BARE],
    ['root, who needs none', { restricted: '1', unshare: 'refused', root: true }, []],
  ])('R5659: %s', (_, system, added) => {
    expect(startedWith(system)).toEqual(added);
    expect(startedWith(system, 'koda://chat/1')).toEqual([...added, 'koda://chat/1']);
  });

  it('R5659: a person who asks for no sandbox gets Koda without one', () => {
    expect(startedWith({ restricted: '1' }, '--no-sandbox')).toEqual(['--no-sandbox']);
  });
});
