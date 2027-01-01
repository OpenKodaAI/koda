/* global process, fetch, URL, Buffer -- a Node script; the lint config gives Node globals to TypeScript files only */
// The compiler for the systems that this computer is not (R5280): Zig, one archive for all of them.
// It is fetched here only, checked against `zig.json` before anything in it runs, and never shipped.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');

/** The bytes of a pinned file, or an error that names it. Its hash decides, not where it came from. */
export async function fetchPinned(pin, get = fetch) {
  const name = basename(new URL(pin.url).pathname);
  const answer = await get(pin.url);
  if (!answer.ok) throw new Error(`${pin.url} answered ${answer.status}`);
  const data = Buffer.from(await answer.arrayBuffer());
  const sha256 = createHash('sha256').update(data).digest('hex');
  if (data.length !== pin.size || sha256 !== pin.sha256)
    throw new Error(`${name} is not the pinned file`);
  return data;
}

/** The folder of the compiler, `zig` in it. The first call on a computer downloads it. */
export async function zigFolder() {
  const pins = JSON.parse(readFileSync(join(root, 'scripts/zig.json'), 'utf8'));
  const here = `${process.platform}-${process.arch}`;
  const pin = pins[here];
  if (!pin) throw new Error(`There is no pinned Zig for ${here}. Build this target on Linux.`);
  const name = basename(pin.url, '.tar.xz');
  const tools = join(root, 'out/tools');
  const folder = join(tools, name);
  if (existsSync(join(folder, 'zig'))) return folder;
  // Unpacked under another name first, so a cut leaves nothing that looks complete.
  const part = join(tools, `${name}.part`);
  rmSync(part, { recursive: true, force: true });
  mkdirSync(part, { recursive: true });
  const archive = join(part, 'zig.tar.xz');
  writeFileSync(archive, await fetchPinned(pin));
  const done = spawnSync('tar', ['-xJf', archive, '-C', part], { stdio: 'inherit' });
  if (done.status !== 0) throw new Error('tar did not unpack Zig (does this computer have xz?)');
  rmSync(folder, { recursive: true, force: true });
  renameSync(join(part, name), folder);
  rmSync(part, { recursive: true, force: true });
  return folder;
}

/** Zig writes its cache here and nowhere else on the computer. */
export const zigEnv = () => {
  const cache = join(root, 'out/tools/zig-cache');
  return { ...process.env, ZIG_GLOBAL_CACHE_DIR: cache, ZIG_LOCAL_CACHE_DIR: cache };
};
