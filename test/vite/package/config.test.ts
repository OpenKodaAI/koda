import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { matchesGlob, dirname, join, resolve } from 'node:path';
import sharp from 'sharp';
import { expect, it } from 'vitest';
import configuration from '../../../electron-builder.config';
import { PICTURES, picture } from '../../../scripts/icon';
import { folderOf } from '../../../scripts/package/layout';
import { LEFT_OUT, RENDERER_ONLY } from '../../../scripts/package/left-out';
import { macSigning, windowsSigning } from '../../../scripts/package/signing';
import { leftBehind } from '../../../scripts/package/smoke';
import { SIGNING_VARIABLES } from '../../../scripts/package/track';
import { confinedProblems, failedSteps, EXPECTED } from '../../../scripts/package/verdict';
import { PackagePartSchema } from '../../../src/contracts/build-manifest';
import { FUSE_NAMES, FUSES, fuseProblems, readFuses } from '../../../src/main/smoke/fuses';
import type { SmokeReport } from '../../../src/main/smoke/report';

const root = resolve(import.meta.dirname, '../../..');

it('L29 AC 2: has every format of the three systems, with the ids and names of L29 §5.1', () => {
  const { appId, productName, protocols, mac, win, linux, nsis, asar } = configuration();
  expect({ appId, productName, asar }).toEqual({
    appId: 'dev.koda.app',
    productName: 'Koda',
    asar: true,
  });
  expect(protocols).toEqual([{ name: 'Koda', schemes: ['koda'] }]);
  expect([mac?.target, win?.target, linux?.target]).toEqual([
    ['dmg', 'zip'],
    ['nsis'],
    ['AppImage', 'deb'],
  ]);
  expect(mac?.minimumSystemVersion).toBe('13.0');
  // Without a signature the name says so, and nobody needs the rights of an administrator.
  expect(mac?.artifactName).toContain('-unsigned');
  expect(nsis).toMatchObject({ perMachine: false, allowElevation: false });
});

it('R5782: the deb brings what the sandbox of commands uses, and says in one line what it is', () => {
  const { deb } = configuration();
  expect(deb?.recommends).toEqual(expect.arrayContaining(['bubblewrap', 'socat']));
  expect(deb?.synopsis?.length).toBeGreaterThan(10);
  expect(deb?.synopsis?.length).toBeLessThan(80);
});

it('L29 §5.5: a package has the settings of its updater, and no service and no token', () => {
  const { publish, detectUpdateChannel } = configuration();
  expect({ publish, detectUpdateChannel }).toEqual({
    publish: {
      provider: 'generic',
      url: 'https://github.com/OpenKodaAI/koda/releases/latest/download',
    },
    detectUpdateChannel: false,
  });
  // L29 §2: the folder of the downloads has the name of the package.
  const { name, scripts } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
    name: string;
    scripts: Record<string, string>;
  };
  expect(`${name}-updater`).toBe('koda-updater');
  expect(scripts['package']).toMatch(/ --publish never$/);
  // Without this name the updater of Windows takes an installer that anybody signed.
  const env = Object.fromEntries(SIGNING_VARIABLES.win32.map((one) => [one, `the ${one}`]));
  expect(windowsSigning(env)).toMatchObject({
    forceCodeSigning: true,
    azureSignOptions: { publisherName: 'the AZURE_SIGNING_PUBLISHER' },
  });
  expect(windowsSigning(env)).not.toHaveProperty('verifyUpdateCodeSignature');
});

it('L14 §5.5: macOS has its words for the microphone, and each helper may open it', () => {
  const { mac } = configuration();
  expect(mac?.extendInfo).toMatchObject({
    NSMicrophoneUsageDescription: expect.stringMatching(/microphone/),
  });
  // Without the entitlement the hardened runtime refuses in silence, and Koda is in no list. The
  // audio runs in a helper, which has the entitlements of `entitlementsInherit`.
  const env = Object.fromEntries(SIGNING_VARIABLES.darwin.map((one) => [one, `the ${one}`]));
  const signed = macSigning(env);
  expect(signed.entitlementsInherit).toBe(signed.entitlements);
  expect(readFileSync(join(root, String(signed.entitlements)), 'utf8')).toMatch(
    /<key>com\.apple\.security\.device\.audio-input<\/key>\s*<true\/>/,
  );
});

it('L29 §5.2: signs the app of a Mac, and leaves the programs whose bytes are pinned', () => {
  const left = [configuration().mac?.signIgnore ?? []].flat().map((one) => new RegExp(one));
  const inside = (path: string) =>
    left.some((one) => one.test(`/release/mac-arm64/Koda.app/Contents/${path}`));
  for (const path of [
    'Resources/resources/helpers/koda-hook',
    'Resources/resources/host-helpers/darwin-arm64/koda-disclaim',
    'Resources/resources/host-helpers/darwin-x64/Koda Desk.app/Contents/MacOS/koda-desk',
  ])
    expect(inside(path), path).toBe(true);
  for (const path of [
    'MacOS/Koda',
    'Frameworks/Koda Helper.app/Contents/MacOS/Koda Helper',
    'Resources/app.asar.unpacked/node_modules/node-pty/prebuilds/darwin-arm64/spawn-helper',
  ])
    expect(inside(path), path).toBe(false);
});

it('L29 §5.2, §5.4: signs the programs of Windows, and leaves those whose bytes are pinned', () => {
  const rules = windowsSigning(
    Object.fromEntries(SIGNING_VARIABLES.win32.map((one) => [one, 'x'])),
  ).signExts;
  // As electron-builder reads them, for each file that it copies into the app.
  const signs = (file: string) =>
    (rules ?? []).some((rule) => file.endsWith(rule)) ||
    (!(rules ?? []).some((rule) => rule.startsWith('!') && file.endsWith(rule.slice(1))) &&
      file.endsWith('.exe'));
  const helpers = PackagePartSchema.options.filter((part) => part.endsWith('.exe'));
  expect(helpers).toHaveLength(8);
  for (const part of helpers) expect(signs(part.replaceAll('/', '\\')), part).toBe(false);
  for (const file of ['Koda.exe', 'node-pty\\winpty-agent.exe', 'ffmpeg.dll', 'a.node'])
    expect(signs(file), file).toBe(true);
});

it('L29 §5.1: has the icon of Koda, and the committed pictures are of the drawing', async () => {
  const { mac, win, linux } = configuration();
  expect([mac, win, linux].map((system) => system?.icon?.toString())).toEqual([
    'scripts/package/icon/icon-mac.png',
    'scripts/package/icon/icon.png',
    'scripts/package/icon/icon.png',
  ]);
  for (const [name, svg] of Object.entries(PICTURES)) {
    const committed = sharp(join(root, 'scripts/package/icon', name));
    expect(await committed.metadata()).toMatchObject({ format: 'png', width: 1024, height: 1024 });
    const [is, should] = await Promise.all(
      [committed, picture(svg, 1024)].map((image) => image.ensureAlpha().raw().toBuffer()),
    );
    // Another system can round the edge of a shape by a little.
    let far = 0;
    for (let i = 0; i < (is?.length ?? 0); i += 1)
      if (Math.abs((is?.[i] ?? 0) - (should?.[i] ?? 255)) > 24) far += 1;
    expect([is?.length, far], `${name}: run pnpm icon`).toEqual([1024 * 1024 * 4, 0]);
  }
});

it('L29 AC 2: leaves no package out that a process of the app loads', () => {
  const sources = ['src/main', 'src/preload', 'src/core', 'src/driver', 'src/contracts'].flatMap(
    (folder) =>
      readdirSync(join(root, folder), { recursive: true, encoding: 'utf8' })
        .filter((file) => file.endsWith('.ts') && !/(?:test|fixture|testing|\.ssh)/.test(file))
        .map((file) => readFileSync(join(root, folder, file), 'utf8')),
  );
  const loaded = new Set(
    sources.flatMap((text) =>
      [
        ...text.matchAll(
          /(?:from|import|import\(|require\(|load\(|onDemand<[^(]*\(|bundled\()\s*'([^'.][^']*)'/g,
        ),
      ].map(([, name = '']) => name),
    ),
  );
  expect(loaded).toContain('better-sqlite3');
  const wrong = RENDERER_ONLY.filter((name) =>
    [...loaded].some((one) => one === name || one.startsWith(name + '/')),
  );
  expect(wrong).toEqual([]);
  expect(LEFT_OUT.every((pattern) => pattern.startsWith('!'))).toBe(true);
});

it('R5501: keeps the files of the packages that the Core loads late', () => {
  const core = join(root, 'src/core');
  const late = readdirSync(core, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
    .flatMap((file) => [
      ...readFileSync(join(core, file), 'utf8').matchAll(/onDemand<[^(]*\('([^']+)'\)/g),
    ])
    .map(([, name = '']) => name);
  expect(late.length).toBeGreaterThan(2);
  const load = createRequire(join(root, 'package.json'));
  for (const name of late) {
    const file = load.resolve(name).replaceAll('\\', '/');
    const inside = file.slice(file.lastIndexOf('/node_modules/') + 1);
    const out = LEFT_OUT.filter((pattern) =>
      matchesGlob(inside, pattern.replace(/^!(?:\*\*\/)?/, '')),
    );
    expect(out, name).toEqual([]);
  }
});

it('L29 AC 21: takes the ONNX library of macOS once, under the name that its module asks for', () => {
  const owner = realpathSync(resolve(root, 'node_modules/@huggingface/transformers'));
  const embeddings = createRequire(join(owner, 'x.js'));
  const folder = join(dirname(embeddings.resolve('onnxruntime-node/package.json')), 'bin/napi-v6');
  const mac = join(folder, 'darwin/arm64');
  const [out] = LEFT_OUT.filter((pattern) => pattern.includes('/libonnxruntime.'));
  const twice = new RegExp(
    `^${out!
      .split('/')
      .at(-1)!
      .replaceAll('.', String.raw`\.`)
      .replace('*', '.+')}$`,
  );
  const libraries = readdirSync(mac).filter((name) => name.endsWith('.dylib'));
  const [left, ...more] = libraries.filter((name) => !twice.test(name));
  expect(more).toEqual([]);
  const module = readFileSync(join(mac, 'onnxruntime_binding.node'), 'latin1');
  expect(module).toContain(`@rpath/${left}`);
});

/** The mark that Electron keeps in its program: a sentinel, the version, the count, the states. */
function program(states: string): Buffer {
  return Buffer.concat([
    Buffer.from('before'),
    Buffer.from('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX', 'latin1'),
    Buffer.from([1, states.length]),
    Buffer.from(states + 'after', 'latin1'),
  ]);
}
const RIGHT = FUSE_NAMES.map((name) => (FUSES[name] ? '1' : '0')).join('');

it('L29 AC 3, L03 AC 12: the fuses are those of L29 §5.3', () => {
  expect(FUSES).toMatchObject({
    RunAsNode: false,
    EnableCookieEncryption: true,
    EnableNodeOptionsEnvironmentVariable: false,
    EnableNodeCliInspectArguments: false,
    EnableEmbeddedAsarIntegrityValidation: true,
    OnlyLoadAppFromAsar: true,
  });
});

it('L29 AC 3, L03 AC 12: reads the fuses back from the program and names a wrong one', async ({
  onTestFinished,
}) => {
  const dir = mkdtempSync(join(tmpdir(), 'koda-fuses-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'koda');
  writeFileSync(file, program(RIGHT));
  expect(fuseProblems(await readFuses(file))).toEqual([]);
  writeFileSync(file, program('1' + RIGHT.slice(1)));
  expect(fuseProblems(await readFuses(file))).toEqual(['RunAsNode is on']);
  // A program without the mark is not one that was packed.
  writeFileSync(file, 'nothing');
  await expect(readFuses(file)).rejects.toThrow();
});

const report = (change: Partial<SmokeReport> = {}): SmokeReport => ({
  koda: 'smoke',
  ok: true,
  version: '1.2.3',
  commit: null,
  platform: 'linux',
  arch: 'x64',
  electron: '45',
  packaged: true,
  track: 'unsigned',
  missingParts: [],
  ms: 9_000,
  steps: EXPECTED.map((name) => ({ name, ok: true, ms: 1 })),
  ...change,
});

it('L29 AC 2: accepts a report in which every step ran and was right', () => {
  expect(failedSteps(report())).toEqual([]);
});

it('L29 AC 2: names the module of a failing step, and a step that did not run', () => {
  const steps = report().steps.filter(({ name }) => name !== 'sqlite-vec');
  const broken = steps.map((step) =>
    step.name === 'node-pty' ? { ...step, ok: false, error: 'no echo' } : step,
  );
  expect(failedSteps(report({ ok: false, steps: broken }))).toEqual([
    'node-pty: no echo',
    'sqlite-vec: did not run',
  ]);
  expect(failedSteps(report({ ms: 60_001 }))).toEqual(['It took 60001 ms of at most 60000']);
  expect(failedSteps(report({ packaged: false }))).toEqual(['This was not a packaged app']);
});

it('L29 AC 2, R5671: the installed deb takes nothing less than a command in the sandbox', () => {
  const said = (saw: string) =>
    report({
      steps: report().steps.map((step) => (step.name === 'sandbox' ? { ...step, saw } : step)),
    });
  for (const saw of ['active', 'active with a bubblewrap of Koda'])
    expect(confinedProblems(said(`${saw}, one command ran`))).toEqual([]);
  for (const saw of ['active', 'unavailable: userns_restricted'])
    expect(confinedProblems(said(saw))).toEqual([`sandbox: ${saw}`]);
  expect(confinedProblems(undefined)).toEqual(['sandbox: nothing']);
});

it('L29 AC 2: finds the folder of each of the six packages', () => {
  const six = (['darwin', 'win32', 'linux'] as const).flatMap((os) =>
    ['x64', 'arm64'].map((arch) => folderOf(os, arch)),
  );
  expect(six).toEqual([
    'mac',
    'mac-arm64',
    'win-unpacked',
    'win-arm64-unpacked',
    'linux-unpacked',
    'linux-arm64-unpacked',
  ]);
});

it('L29 AC 2: names what the app left in the home folder', ({ onTestFinished }) => {
  const home = mkdtempSync(join(tmpdir(), 'koda-left-'));
  onTestFinished(() => rmSync(home, { recursive: true }));
  for (const name of ['tmp', '.cache/fontconfig']) mkdirSync(join(home, name), { recursive: true });
  writeFileSync(join(home, 'report.json'), '{}');
  expect(leftBehind(home, 'linux')).toEqual([]);
  for (const name of ['.config/koda', 'tmp/koda-1', '.cache/koda'])
    mkdirSync(join(home, name), { recursive: true });
  expect(leftBehind(home, 'linux')).toEqual(['.config', 'tmp/koda-1', '.cache/koda']);
  expect(leftBehind(home, 'darwin')).toEqual(['tmp/koda-1', '.cache/koda']);
});

/** electron-builder takes gzip without a word when the tool cannot do what the line says. */
it('L29 AC 21: the tool of the AppImage knows the compression that is asked for', () => {
  const { appImage, toolsets } = configuration();
  expect(appImage?.compression).toBe('zstd');
  expect(toolsets?.appimage ?? '0.0.0').not.toBe('0.0.0');
});
