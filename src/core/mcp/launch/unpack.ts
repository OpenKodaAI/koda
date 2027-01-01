import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, posix, win32 } from 'node:path';
import { extract, list } from 'tar';
import { KodaError } from '../../kernel';
import { readValidatedZip, validateArchiveEntries } from '../../storage';

const limits = {
  maxFiles: 40_000,
  maxFileBytes: 256 * 1024 * 1024,
  maxTotalBytes: 768 * 1024 * 1024,
};
function fail(): never {
  throw new KodaError('mcp.runtime_verify_failed');
}
function prefix(names: string[]) {
  const first = names[0]?.split('/')[0];
  return first && names.every((name) => name.startsWith(first + '/')) ? first + '/' : '';
}
export async function unpackRuntime(file: string, cwd: string, zip: boolean, signal: AbortSignal) {
  if (zip) {
    const files = await readValidatedZip(file, limits, signal);
    const root = prefix(files.map((f) => f.name));
    for (const entry of files) {
      const dest = join(cwd, entry.name.slice(root.length));
      await mkdir(dirname(dest), { recursive: true, mode: 0o700 });
      await writeFile(dest, entry.bytes, { mode: 0o700, flag: 'wx', signal });
    }
    return;
  }
  const entries: { name: string; type: 'file' | 'directory'; size: number }[] = [];
  const links = new Set<string>();
  let unsafe = false;
  await list({
    file,
    strict: true,
    onReadEntry(entry) {
      if (entries.length >= limits.maxFiles) {
        unsafe = true;
        return;
      }
      if (entry.type === 'SymbolicLink') {
        const target = posix.join(posix.dirname(entry.path), entry.linkpath ?? '');
        if (
          !entry.linkpath ||
          // `C:/x` is not absolute for `posix`, and it is where the link would point on Windows.
          [posix, win32].some((paths) => paths.isAbsolute(entry.linkpath ?? '')) ||
          target.split('/')[0] !== entry.path.split('/')[0]
        )
          unsafe = true;
        links.add(entry.path);
      } else if (entry.type !== 'File' && entry.type !== 'Directory') unsafe = true;
      entries.push({
        name: entry.path,
        size: entry.size,
        type: entry.type === 'Directory' ? 'directory' : 'file',
      });
    },
  });
  if (signal.aborted) throw new KodaError('rpc.cancelled');
  if (unsafe) fail();
  validateArchiveEntries(entries, limits);
  const root = prefix(entries.map((e) => e.name));
  if (!root) fail();
  // The bundled npm and npx links are unnecessary. Never extract a link, even one inside the archive.
  await extract({
    file,
    cwd,
    strict: true,
    strip: 1,
    noChmod: true,
    noMtime: true,
    preserveOwner: false,
    filter: (name) => !links.has(name),
  });
}
