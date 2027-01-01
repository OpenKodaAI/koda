import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DESKTOP_ENTRIES, ENTRIES, layOut, trace } from '../../scripts/host-bundle/trace';

let folder: string;
beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), 'koda-trace-')));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const put = (path: string, text = '') => {
  mkdirSync(dirname(join(folder, path)), { recursive: true });
  writeFileSync(join(folder, path), text);
};

describe('the files that a host needs (L29 §5.6)', () => {
  beforeEach(() => {
    for (const entry of [...ENTRIES, ...DESKTOP_ENTRIES]) put(entry + '.js');
  });

  it('follows imports from the entries of a host and leaves the desktop out', () => {
    put('core-cli.js', 'import{a}from"./chunks/a.js";import"node:fs";const b=import(`ws`)');
    put('chunks/a.js', 'import z from "@scope/zod/v4";import "./b.js";from"missing"');
    put('chunks/b.js', "import'./a.js'");
    put('chunks/desk.js');
    put('index.js', 'import "./chunks/desk.js";import"electron"');
    const { files, packages } = trace(folder, (name) => ['ws', '@scope/zod'].includes(name));
    expect(files).toContain('core-cli.js');
    expect(files).toEqual(expect.arrayContaining(['chunks/a.js', 'chunks/b.js', 'pty-host.js']));
    expect(files).not.toContain('chunks/desk.js');
    expect(files).not.toContain('index.js');
    expect(packages).toEqual(['@scope/zod', 'ws']);
  });

  it('knows each entry that the build of the app names', () => {
    const config = readFileSync(join(import.meta.dirname, '../../electron.vite.config.ts'), 'utf8');
    const main = config.slice(config.indexOf('main: {'), config.indexOf('preload: {'));
    const named = [...main.matchAll(/^ {10}'?([\w-]+)'?: resolve\(/gm)].map(([, name]) => name);
    expect(named.length).toBeGreaterThan(10);
    expect([...ENTRIES, ...DESKTOP_ENTRIES].sort()).toEqual(named.sort());
  });

  it('stops when the build has an entry that nobody placed', () => {
    put('new-worker.js');
    expect(() => trace(folder, () => true)).toThrow('which entries a host needs');
  });
});

/** The layout of pnpm: a store, and links to it. */
function store(name: string, version: string, dependencies: Record<string, string> = {}) {
  const home = `node_modules/.pnpm/${name}@${version}/node_modules`;
  put(`${home}/${name}/package.json`, JSON.stringify({ name, version, dependencies }));
  for (const [other, wanted] of Object.entries(dependencies))
    link(`node_modules/.pnpm/${other}@${wanted}/node_modules/${other}`, `${home}/${other}`);
}
const link = (to: string, at: string) =>
  symlinkSync(join(folder, to), join(folder, at), 'junction');

it('takes a package that has the name of a module of Node', () => {
  store('string_decoder', '1');
  store('readable-stream', '1', { string_decoder: '1' });
  link(
    'node_modules/.pnpm/readable-stream@1/node_modules/readable-stream',
    'node_modules/readable-stream',
  );
  expect(layOut(folder, ['readable-stream'], 'linux-x64').map(({ at }) => at)).toEqual([
    'node_modules/readable-stream',
    'node_modules/string_decoder',
  ]);
});

it('lays out one folder without links, with a second version where Node looks first', () => {
  store('c', '1');
  store('c', '2');
  store('sqlite-vec-darwin-arm64', '1');
  store('b', '1', { c: '2' });
  store('a', '1', { b: '1', c: '1', 'sqlite-vec-darwin-arm64': '1' });
  link('node_modules/.pnpm/a@1/node_modules/a', 'node_modules/a');
  const at = (path: string, version: string, name: string) => ({
    at: path,
    from: join(folder, `node_modules/.pnpm/${name}@${version}/node_modules/${name}`),
  });
  expect(layOut(folder, ['a', 'not-installed'], 'linux-x64')).toEqual([
    at('node_modules/a', '1', 'a'),
    at('node_modules/b', '1', 'b'),
    at('node_modules/b/node_modules/c', '2', 'c'),
    at('node_modules/c', '1', 'c'),
  ]);
});
