import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as z from 'zod';
import { packageParts, type BuildManifest } from '@koda/contracts/build-manifest';
import { isKodaError } from '@koda/contracts/errors';
import type { HostTarget, PinnedFile } from '@koda/contracts/host-builds';
import { selectBaseEnvironment } from '@koda/contracts/security/child-env';
import { anchorKeychain } from '../bridge/keychain';
import { GUIDE_FILE, guideAddon } from '../permissions/addon';
import { withApp } from './desk-app';
import type { Step } from './runner';

const PROGRAMS = {
  kodaHook: 'koda-hook',
  gitCredentialHelper: 'koda-git-credential',
  kodaDesk: 'koda-desk',
  kodaWinsup: 'koda-winsup',
  kodaNetbridge: 'koda-netbridge',
} as const;
/** The app starts these itself and has a copy for that. On other systems the second one is a script. */
const OWN = new Set(['koda-hook', 'koda-git-credential']);
const Answer = z.object({ helper: z.string(), protocol: z.int() });

function start(program: string, args: string[]): Promise<string> {
  const env = selectBaseEnvironment(process.env, process.platform, []);
  return new Promise((resolve, reject) => {
    execFile(program, args, { env, timeout: 10_000, windowsHide: true }, (error, out) =>
      error ? reject(new Error(`it did not run: ${error.code ?? error.signal}`)) : resolve(out),
    );
  });
}

/** The app starts a helper only when it is a file of its own with the bytes of the manifest. */
export function checkPin(file: string, pin: PinnedFile): void {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile()) throw new Error('the file is missing');
  if (stat.nlink !== 1) throw new Error('the file has a second name');
  const sha256 = createHash('sha256').update(readFileSync(file)).digest('hex');
  if (stat.size !== pin.size || sha256 !== pin.sha256)
    throw new Error('the file is not the one of the manifest');
}

async function selfTest(file: string, program: string): Promise<void> {
  const answer = Answer.parse(JSON.parse(await start(file, ['selftest'])));
  if (answer.helper !== program) throw new Error('another program answered');
}

/** The one helper that is an app: macOS has to accept its signature too (L29 AC 25). */
const appTest = (file: string, program: string): Promise<void> =>
  withApp(readFileSync(file), async (app) => {
    await start('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
    await selfTest(join(app, 'Contents/MacOS', program), program);
  });

/** Every helper for this system runs its own check: the ones of the app and the ones for hosts. */
export function helperSteps(resources: string, manifest: BuildManifest): Step[] {
  const target: HostTarget = `${manifest.platform}-${manifest.arch}`;
  const pins = manifest.hostHelpers[target];
  const suffix = manifest.platform === 'win32' ? '.exe' : '';
  return Object.entries(PROGRAMS).flatMap(([name, program]) => {
    const pin = pins?.[name as keyof typeof PROGRAMS];
    if (!pin) return [];
    const own = join(resources, 'helpers', program + suffix);
    const host = join(resources, 'host-helpers', target, program + suffix);
    return {
      name: program,
      async run() {
        const files = OWN.has(program) ? [own, host] : [host];
        for (const file of files) {
          checkPin(file, pin);
          const isApp = manifest.platform === 'darwin' && program === 'koda-desk';
          await (isApp ? appTest : selfTest)(file, program);
        }
        return `${files.length === 2 ? 'app and hosts' : 'hosts'}, bytes as in the manifest`;
      },
    };
  });
}

/** A part is there or on the list, and never both, so the list of the build cannot go stale. */
export const partsStep = (resources: string, { missingParts, platform }: BuildManifest): Step => ({
  name: 'parts',
  run() {
    const listed = new Set(missingParts.map(({ part }) => part));
    const parts = packageParts(platform);
    const problems = parts.flatMap((part) => {
      const there = existsSync(join(resources, part));
      if (there === listed.has(part))
        return [`${part} is ${there ? 'there and' : 'not there and not'} listed as missing`];
      return [];
    });
    if (problems.length > 0) throw new Error(problems.join('; '));
    return Promise.resolve(`${parts.length - listed.size} there, ${listed.size} listed as missing`);
  },
});

/**
 * Main loads the addon and asks for an item that nobody has. The answer can also be a number of
 * macOS: the smoke run has a home folder of its own, without a keychain. It makes no item.
 */
export const keychainStep = (resources: string): Step => ({
  name: 'koda-keychain',
  async run() {
    const keychain = anchorKeychain(resources, process.platform);
    if (!keychain) return 'not in this build';
    try {
      if ((await keychain.read('smoke')) !== null) throw new Error('it read an item of nobody');
      return 'loaded, no item';
    } catch (error) {
      const said = isKodaError(error) ? error.detail : undefined;
      if (!said || !/^keychain: -\d+$/.test(said)) throw error;
      return `loaded, macOS says ${said.slice('keychain: '.length)}`;
    }
  },
});

/** Main loads the addon of the guide and looks once. Nobody is asked for anything. */
export const guideStep = (resources: string): Step => ({
  name: 'koda-guide',
  run() {
    if (!existsSync(join(resources, GUIDE_FILE))) return Promise.resolve('not in this build');
    const seen = guideAddon([resources], process.platform)?.settings();
    if (!seen) throw new Error('it does not load, or its answer has another shape');
    return Promise.resolve(`loaded, the settings are ${seen.open ? 'open' : 'closed'}`);
  },
});

/** The `rg` of the package, which the search and the sandbox start (L08 §5.7). */
export const ripgrepStep = (unpacked: string): Step => ({
  name: 'ripgrep',
  async run() {
    const { platform, arch } = process;
    const folder = join(unpacked, 'node_modules/@vscode', `ripgrep-${platform}-${arch}`, 'bin');
    const said = await start(join(folder, platform === 'win32' ? 'rg.exe' : 'rg'), ['--version']);
    return said.split('\n')[0]?.trim() ?? '';
  },
});
