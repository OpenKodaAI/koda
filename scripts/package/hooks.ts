/** What Koda does around the packing step of electron-builder (L29 §5.1–§5.3). */
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import type { AfterPackContext } from 'electron-builder';
import { preparePtyHelper } from '../pty-helper.mjs';
import { releaseBundleProblems } from '../release-bundle.ts';
import type { Arch, Platform, Target } from './binaries.ts';
import { flip } from './fuses.ts';
import { packedApp } from './layout.ts';
import { buildManifest } from './manifest.ts';
import { desktopNotices, NOTICES } from './notices/index.ts';
import { missingParts, partsOf } from './parts.ts';
import { binaryProblems, prune } from './prune.ts';
import type { Env } from './track.ts';

/** The numbers of `Arch` in electron-builder, whose module is too large to load for two names. */
const ARCHS: Readonly<Record<number, Arch>> = { 1: 'x64', 3: 'arm64' };

function targetOf(context: { electronPlatformName: string; arch: number }): Target {
  const platform = context.electronPlatformName;
  const arch = ARCHS[context.arch];
  if ((platform !== 'darwin' && platform !== 'linux' && platform !== 'win32') || !arch)
    throw new Error(`Koda has no package for ${platform} and architecture ${context.arch}`);
  return { platform, arch };
}

/** What `extraResources` copies into the app, made new for each package. */
export const stageOf = (root: string, target: Target): string =>
  join(root, 'out/package', `${target.platform}-${target.arch}`);

/**
 * Puts the files of the package that no source holds in one folder. Every file is a copy of its
 * own: the app starts no helper that has a second name on the disk (ADR 0167).
 */
export function stage(root: string, target: Target, version: string, env: Env): string {
  const problems = releaseBundleProblems(join(root, 'out'));
  if (problems.length > 0) throw new Error(`Refusing to package: ${problems.join(', ')}`);
  const folder = stageOf(root, target);
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  const parts = partsOf(target, join(root, 'out'));
  const missing = missingParts(parts, env['KODA_PACKAGE_WITHOUT']);
  const manifest = buildManifest({ root, target, version, parts, missing, env });
  if (manifest.signingTrack === 'signed' && missing.length > 0)
    throw new Error(`A signed package has every part, and this one has no ${missing[0]?.part}`);
  for (const { part, from, to } of parts) {
    if (missing.some((gap) => gap.part === part)) continue;
    for (const path of to) {
      mkdirSync(dirname(join(folder, path)), { recursive: true });
      copyFileSync(from, join(folder, path));
      // A download of CI has no execute bits.
      if (path.includes('helpers/')) chmodSync(join(folder, path), 0o755);
    }
  }
  const phone = join(root, 'out/pwa');
  if (existsSync(phone)) cpSync(phone, join(folder, 'pwa'), { recursive: true });
  writeFileSync(join(folder, 'build-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return folder;
}

export function beforePack(context: Omit<AfterPackContext, 'targets'>): void {
  const { projectDir, appInfo } = context.packager;
  mkdirSync(join(projectDir, 'out'), { recursive: true });
  writeFileSync(join(projectDir, 'out', NOTICES), desktopNotices(projectDir));
  stage(projectDir, targetOf(context), appInfo.version, process.env);
}

/** After the files are in place and before anything is signed. The fuses come last. */
export async function afterPack(context: AfterPackContext): Promise<void> {
  const target = targetOf(context);
  const app = packedApp(context.appOutDir, target.platform);
  const unpacked = join(app.resources, 'app.asar.unpacked');
  if (target.platform === 'darwin')
    preparePtyHelper(join(unpacked, 'node_modules/node-pty'), target.arch);
  const gone = prune(unpacked, target);
  process.stdout.write(`  • took out ${gone.length} files for other systems\n`);
  // The notices of the package send a person there for what Chromium brings (L29 §5.12).
  const chromium = target.platform === 'darwin' ? app.resources : context.appOutDir;
  if (!existsSync(join(chromium, 'LICENSES.chromium.html')))
    throw new Error('Electron brought no LICENSES.chromium.html');
  const problems = binaryProblems(app, target);
  if (problems.length > 0)
    throw new Error(`This is not a package for ${name(target)}:\n${problems.join('\n')}`);
  rmSync(stageOf(context.packager.projectDir, target), { recursive: true, force: true });
  await flip(target.platform === 'darwin' ? app.app : app.program, target.platform);
}

const name = ({ platform, arch }: { platform: Platform; arch: Arch }) => `${platform}-${arch}`;
