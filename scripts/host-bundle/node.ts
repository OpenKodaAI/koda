/** Node of the bundle, what must lie beside it, and the headers for the modules. */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { readTarGz, readZip, type Entry } from './archive.ts';
import { muslLibraries, withRunPath } from './musl.ts';
import { out, pinned, pinsIn, root } from './pins.ts';
import { isWindows, systemOf, type Target } from './targets.ts';

/**
 * macOS: without this program a grant for the screen would go to every child of the Core (R5062).
 * Windows: it puts each child of the Core into a Job Object (R5282).
 */
export const besideNode = (target: Target): string | undefined =>
  isWindows(target)
    ? 'koda-winsup.exe'
    : target.startsWith('darwin-')
      ? 'koda-disclaim'
      : undefined;

export async function nodeOf(target: Target): Promise<{ headers: string; entries: Entry[] }> {
  const pin = pinsIn('node.json')[target];
  const system = systemOf(target);
  if (!pin || !system) throw new Error('node.json has no Node for ' + target);
  const archive = await pinned(pin);
  const name = basename(new URL(pin.url).pathname).replace(/\.(?:tar\.gz|zip)$/, '');
  const windows = isWindows(target);
  const files = windows ? readZip(archive) : readTarGz(archive);
  const take = (from: string, to: string, executable: boolean): Entry => {
    const data = files.find((file) => file.path === `${name}/${from}`)?.data;
    if (!data) throw new Error(from + ' is missing in ' + name);
    return { path: to, data, executable };
  };
  const program = windows
    ? take('node.exe', 'bin/node.exe', true)
    : take('bin/node', 'bin/node', true);
  if (system.musl) program.data = withRunPath(program.data, join(out, 'natives', target + '-node'));
  const headers = join(out, 'node', name);
  if (system.platform === 'linux' && !existsSync(join(headers, 'done'))) {
    mkdirSync(headers, { recursive: true });
    const file = join(out, 'cache', basename(new URL(pin.url).pathname));
    // `node-gyp` in the container runs on this Node (`natives.ts`). Zig only needs the headers.
    const parts = ['include', ...(target === 'linux-x64' ? ['bin/node'] : [])];
    execFileSync('tar', [
      ...['-xzf', file, '-C', join(out, 'node')],
      ...parts.map((part) => `${name}/${part}`),
    ]);
    writeFileSync(join(headers, 'done'), '');
  }
  return {
    headers,
    entries: [
      program,
      take('LICENSE', 'LICENSE', false),
      ...helper(target),
      ...(system.musl ? await muslLibraries(system.arch) : []),
    ],
  };
}

function helper(target: Target): Entry[] {
  const name = besideNode(target);
  if (name === undefined) return [];
  const file = join(root, 'out/helpers', target, name);
  if (!existsSync(file))
    throw new Error(`${name} is missing. Run \`pnpm helpers ${target}\` or take it from its job.`);
  return [{ path: 'bin/' + name, data: readFileSync(file), executable: true }];
}
