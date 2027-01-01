import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { binaryOf, runsOn, type Target } from '../../../scripts/package/binaries';
import { binaryProblems, prune } from '../../../scripts/package/prune';
import { ARM64, X64, X86_PE, asar, elf, fatMachO, machO, pe } from './headers';

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));
function folder(files: Record<string, Buffer>): string {
  const root = mkdtempSync(join(tmpdir(), 'koda-pack-'));
  roots.push(root);
  for (const [path, data] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), data);
  }
  return root;
}
const linux: Target = { platform: 'linux', arch: 'x64' };
const mac: Target = { platform: 'darwin', arch: 'arm64' };
const windows: Target = { platform: 'win32', arch: 'x64' };
const fits = (data: Buffer, target: Target) => {
  const binary = binaryOf(data);
  return binary !== undefined && runsOn(binary, target);
};

it('L29 AC 4: reads the system and the processor from the header', () => {
  expect(binaryOf(elf(X64.elf))).toEqual({ platform: 'linux', archs: ['x64'] });
  expect(binaryOf(machO(ARM64.mach))).toEqual({ platform: 'darwin', archs: ['arm64'] });
  expect(binaryOf(pe(ARM64.pe))).toEqual({ platform: 'win32', archs: ['arm64'] });
  expect([fits(elf(X64.elf), linux), fits(elf(ARM64.elf), linux)]).toEqual([true, false]);
  expect([fits(pe(X64.pe), windows), fits(pe(ARM64.pe), windows)]).toEqual([true, false]);
});

it('L29 AC 4: a universal file of macOS runs on each processor that is in it', () => {
  const both = fatMachO(X64.mach, ARM64.mach);
  expect(binaryOf(both)).toEqual({ platform: 'darwin', archs: ['x64', 'arm64'] });
  expect(fits(both, mac)).toBe(true);
  expect(fits(fatMachO(X64.mach), mac)).toBe(false);
  // A class file of Java begins with the same four bytes.
  const java = Buffer.from([0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 65, 0, 0, 0, 0]);
  expect(binaryOf(java)).toBeUndefined();
});

it('L29 AC 4: a library for musl is foreign to the desktop app', () => {
  expect(fits(elf(X64.elf, '/lib64/ld-linux-x86-64.so.2'), linux)).toBe(true);
  expect(fits(elf(X64.elf, '/lib/ld-musl-x86_64.so.1'), linux)).toBe(false);
});

it('L29 AC 4: Windows starts a 32-bit program and loads no 32-bit library', () => {
  expect(fits(pe(X86_PE), windows)).toBe(true);
  expect(fits(pe(X86_PE, true), windows)).toBe(false);
});

it('L29 AC 4: a cut or senseless header is no program', () => {
  for (const data of [elf(X64.elf).subarray(0, 12), Buffer.from('MZ and so on'), Buffer.alloc(0)])
    expect(binaryOf(data)).toBeUndefined();
});

it('L29 AC 4: takes out the files of other systems, whatever their names say', () => {
  const root = folder({
    'a/prebuilds/linux-x64/a.node': elf(X64.elf),
    'a/prebuilds/darwin-arm64/a.node': machO(ARM64.mach),
    'a/prebuilds/win32-x64/a.dll': pe(X64.pe, true),
    // The name is of this system and the content is not.
    'a/linux-x64.node': elf(ARM64.elf),
    'a/README.md': Buffer.from('text about a.dll'),
  });
  expect(prune(root, linux).sort()).toEqual([
    'a/linux-x64.node',
    'a/prebuilds/darwin-arm64/a.node',
    'a/prebuilds/win32-x64/a.dll',
  ]);
  expect(existsSync(join(root, 'a/prebuilds/linux-x64/a.node'))).toBe(true);
  expect(existsSync(join(root, 'a/README.md'))).toBe(true);
  expect(existsSync(join(root, 'a/prebuilds/darwin-arm64'))).toBe(false);
});

it('L29 AC 4: accepts an app whose programs are unpacked or helpers', () => {
  const app = folder({
    koda: elf(X64.elf),
    'resources/app.asar': asar({ 'index.js': Buffer.from('// code') }),
    'resources/app.asar.unpacked/a.node': elf(X64.elf),
    'resources/resources/helpers/koda-hook': elf(X64.elf),
    'resources/resources/addons/koda-keychain.node': elf(X64.elf),
    // Cargo for a host of another system.
    'resources/resources/host-helpers/win32-x64/koda-hook.exe': pe(X64.pe),
  });
  expect(binaryProblems({ app, resources: join(app, 'resources') }, linux)).toEqual([]);
});

it('L29 AC 4: names each program that is foreign, packed or in a wrong place', () => {
  const app = folder({
    'resources/app.asar': asar({ 'lib.node': elf(X64.elf), 'index.js': Buffer.from('// code') }),
    'resources/app.asar.unpacked/other.node': machO(ARM64.mach),
    'resources/resources/tool': elf(X64.elf),
  });
  expect(binaryProblems({ app, resources: join(app, 'resources') }, linux).sort()).toEqual([
    'app.asar/lib.node: packed, so the system cannot load it',
    'resources/app.asar.unpacked/other.node: built for darwin arm64',
    'resources/resources/tool: outside app.asar.unpacked and the helpers',
  ]);
});

it('R5621: names what Ubuntu 22.04 has no version of, such as a module of a newer runner', () => {
  const asking = (...versions: string[]) =>
    Buffer.concat([elf(X64.elf), Buffer.from(`\0${versions.join('\0')}\0`)]);
  const app = folder({
    koda: asking('GLIBC_2.35', 'GLIBCXX_3.4.30'),
    'resources/app.asar': asar({ 'index.js': Buffer.from('// code') }),
    'resources/app.asar.unpacked/pty.node': asking('GLIBC_2.34', 'GLIBC_2.43'),
  });
  expect(binaryProblems({ app, resources: join(app, 'resources') }, linux)).toEqual([
    'resources/app.asar.unpacked/pty.node: asks for GLIBC_2.43',
  ]);
});
