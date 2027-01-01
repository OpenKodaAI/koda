import { describe, expect, it } from 'vitest';
import type { Listed } from '../../scripts/host-bundle/archive';
import { needed, problems, tooNew } from '../../scripts/host-bundle/check';
import { foreign, isProgram, wanted } from '../../scripts/host-bundle/files';
import { TARGETS } from '../../scripts/host-bundle/targets';
import { elfOf, machOf, peOf } from '../fixtures/binaries';

const MACHINE = '/home/builder/koda';
const file = (path: string, data = ''): Listed => ({
  path,
  data: Buffer.from(data, 'latin1'),
  executable: false,
  kind: 'file',
});
/** One of each kind that a bundle may have, after what the target needs. */
const REST = [
  file('LICENSE'),
  file('app/package.json'),
  file('app/chunks/kernel-B2x.js'),
  file('app/resources/skills/koda/SKILL.md'),
  file('app/node_modules/@scope/one/node_modules/two/LICENSE.md'),
];
const good = (target: (typeof TARGETS)[number]) => [
  ...REST,
  ...needed(target).map((path) => file(path)),
];
const elf = (...versions: string[]) => '\x7fELF\0' + versions.join('\0') + '\0';

describe('what a host gets of a package (L29 §5.6)', () => {
  it.each([
    ['dist/index.js', 'zod', true],
    ['LICENSE', 'zod', true],
    ['dist/index.d.ts', 'zod', false],
    ['dist/index.js.map', 'zod', false],
    ['src/index.ts', 'zod', false],
    ['test/index.js', 'zod', false],
    ['README.md', 'zod', false],
    ['deps/sqlite3/sqlite3.c', 'better-sqlite3', false],
    ['prebuilds/linux-x64/pty.node', 'node-pty', true],
    ['prebuilds/darwin-arm64/pty.node', 'node-pty', false],
    ['prebuilds/win32-x64/conpty.node', 'node-pty', false],
    ['vec0.so', 'sqlite-vec-linux-x64', true],
    ['bin/rg', 'ripgrep-linux-x64', true],
    ['bin/rg', 'ripgrep-darwin-arm64', false],
  ])('%s of %s: %s', (path, name, expected) => {
    expect(wanted(path, name, 'linux-x64')).toBe(expected);
  });

  it('knows a package for another system and a program without an ending', () => {
    expect(foreign('sqlite-vec-windows-x64', 'linux-x64')).toBe(true);
    expect(foreign('sqlite-vec-windows-x64', 'win32-x64')).toBe(false);
    expect(foreign('sqlite-vec', 'linux-x64')).toBe(false);
    expect(isProgram('bin/rg')).toBe(true);
    expect(isProgram('bin/cli.js')).toBe(false);
  });

  it('takes the ONNX library of macOS once', () => {
    const of = (file: string) =>
      wanted('bin/napi-v6/darwin/arm64/' + file, 'onnxruntime-node', 'darwin-arm64');
    expect(of('onnxruntime_binding.node')).toBe(true);
    expect(of('libonnxruntime.1.dylib')).toBe(true);
    expect(of('libonnxruntime.1.30.0.dylib')).toBe(false);
  });
});

describe('the check of a finished bundle (L29 §5.6)', () => {
  it.each(TARGETS)(
    'L29 AC 13: accepts a whole bundle for %s and names what is missing',
    (target) => {
      expect(problems(good(target), target, MACHINE)).toEqual([]);
      for (const path of needed(target))
        expect(
          problems(
            good(target).filter((entry) => entry.path !== path),
            target,
            MACHINE,
          ),
        ).toEqual(['missing: ' + path]);
    },
  );

  it.each(TARGETS)('L29 AC 13: a bundle for %s has no program of another system', (target) => {
    const [os = '', ...rest] = target.split('-');
    const arch = rest.at(-1) === 'arm64' ? 'arm64' : 'x64';
    const other = arch === 'x64' ? 'arm64' : 'x64';
    const made = { linux: elfOf, darwin: machOf, win32: peOf };
    const own = made[os as keyof typeof made];
    const wrong = (data: Buffer) =>
      problems(
        [...good(target), { ...file('app/node_modules/a/LICENSE'), data }],
        target,
        MACHINE,
      ).filter((problem) => problem.endsWith(': app/node_modules/a/LICENSE'));
    for (const [name, build] of Object.entries(made))
      for (const built of ['x64', 'arm64'] as const)
        expect([name, built, wrong(build(built)).length]).toEqual([
          name,
          built,
          build === own && built !== other ? 0 : 1,
        ]);
  });

  it.each<[string, Listed]>([
    ['leads out of the folder: ../.ssh/config', file('../.ssh/config')],
    ['leads out of the folder: /etc/passwd', file('/etc/passwd')],
    ['leads out of the folder: app/./x.js', file('app/./x.js')],
    ['not a plain file: app/chunks/a.js', { ...file('app/chunks/a.js'), kind: 'other' }],
    ['a path is there twice', file('bin/node')],
    ['does not belong here: app/core-cli.js.map', file('app/core-cli.js.map')],
    ['does not belong here: app/.env', file('app/.env')],
    ['does not belong here: app/node_modules/a/.env', file('app/node_modules/a/.env')],
    ['does not belong here: app/node_modules/a/a.ts', file('app/node_modules/a/a.ts')],
    [
      'has hooks of the test build: app/chunks/a.js',
      file('app/chunks/a.js', 'function contractWithTestHooks() {}'),
    ],
    [
      'has hooks of the test build: app/core-cli.js',
      file('app/core-cli.js', 'function steeredClock(base) {}'),
    ],
    [
      'names a folder of the build machine: app/chunks/a.js',
      file('app/chunks/a.js', MACHINE + '/src'),
    ],
    [
      'asks for GLIBC_2.34: app/node_modules/a/build/Release/a.node',
      file('app/node_modules/a/build/Release/a.node', elf('GLIBC_2.2.5', 'GLIBC_2.34')),
    ],
  ])('names what must not be there: %s', (problem, entry) => {
    expect(problems([...good('linux-x64'), entry], 'linux-x64', MACHINE)).toContain(problem);
  });

  it('reads the versions that a library asks for, with the limits of Debian 11', () => {
    const asked = elf('GLIBC_2.31', 'GLIBC_2.31.1', 'GLIBC_3.0', 'GLIBCXX_3.4.28', 'CXXABI_1.3.13');
    expect(tooNew(Buffer.from(asked, 'latin1'))).toEqual([
      'CXXABI_1.3.13',
      'GLIBC_2.31.1',
      'GLIBC_3.0',
    ]);
    expect(tooNew(Buffer.from('text\0GLIBC_9.9\0'))).toEqual([]);
  });
});
