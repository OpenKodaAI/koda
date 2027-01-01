import { lstatSync, realpathSync, renameSync, unlinkSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import type { ArchiveFile, ZipSource } from '../storage';
import { KodaError } from '../kernel';
import { exact, scratch } from './disk';
import { readVerified, hash } from './files';
import { renderSkill } from './format';
import { read, type Context, type Row } from './records';
import { sanitize } from './review';

function failed(): never {
  throw new KodaError('export.write_failed');
}
function verify(ctx: Context, entry: ArchiveFile) {
  if (sanitize(ctx, entry) !== entry) failed();
  return entry;
}
async function collect(ctx: Context, row: Row) {
  const entries: ArchiveFile[] = [
    verify(ctx, { name: 'SKILL.md', bytes: renderSkill(row), mode: 0o100644 }),
  ];
  for (const file of row.files) {
    const bytes = await readVerified(ctx.blobs, file);
    entries.push(
      verify(ctx, { name: file.path, bytes, mode: file.executable ? 0o100755 : 0o100644 }),
    );
  }
  if (read(ctx, row.id).version !== row.version) throw new KodaError('db.conflict');
  return entries;
}
export async function exportFiles(ctx: Context, id: string) {
  return collect(ctx, read(ctx, id));
}

function destination(ctx: Context, path: string) {
  if (!isAbsolute(path)) failed();
  const folder = realpathSync.native(dirname(path));
  const inside = relative(realpathSync.native(ctx.dataDir), folder);
  if (!isAbsolute(inside) && inside !== '..' && !inside.startsWith('..' + sep)) failed();
  const dest = join(folder, basename(path));
  const parent = lstatSync(folder);
  const target = lstatSync(dest, { throwIfNoEntry: false });
  if (target && (!target.isFile() || target.nlink !== 1)) failed();
  return {
    dest,
    temp: join(folder, '.koda-' + ctx.ids.ulid() + '.zip'),
    check() {
      exact(folder);
      const current = lstatSync(folder);
      if (parent.dev !== current.dev || parent.ino !== current.ino) failed();
      const changed = lstatSync(dest, { throwIfNoEntry: false });
      if (changed?.ino !== target?.ino || changed?.ctimeMs !== target?.ctimeMs) failed();
    },
  };
}

/** Spool a skill at a time, then validate the hashes reported by the streaming writer. */
async function zip(ctx: Context, rows: Row[], temp: string) {
  const stage = scratch(ctx.dataDir, 'exports', 'skills-');
  const entries: ZipSource[] = [];
  const expected: string[] = [];
  try {
    for (const row of rows) {
      const source = await collect(ctx, row);
      for (const { name, bytes, mode } of source) {
        stage.check();
        const file = join(stage.dir, String(entries.length));
        await writeFile(file, bytes, { flag: 'wx', mode: 0o600 });
        entries.push({ name: row.name + '/' + name, file, mode });
        expected.push(hash(bytes));
      }
    }
    const last = entries.shift();
    if (!last) failed();
    const doc = rows[0];
    if (!doc) failed();
    stage.check();
    await ctx.archives.writeZip(temp, entries, (written) => {
      if (written.some((entry, i) => entry.sha256 !== expected[i + 1])) failed();
      return { name: last.name, bytes: renderSkill(doc), mode: 0o100644 };
    });
  } finally {
    stage.remove();
  }
}

export async function exportZip(ctx: Context, ids: string[]) {
  if (!ctx.bridge) throw new KodaError('core.no_host');
  const { path } = await ctx.bridge.call('os.pickSave', {
    defaultName: 'skills.zip',
    extensions: ['zip'],
  });
  if (!path) throw new KodaError('rpc.cancelled');
  const rows = ids.map((id) => read(ctx, id));
  if (!rows.length || rows.length > 50 || new Set(rows.map((r) => r.name)).size !== rows.length)
    failed();
  try {
    const output = destination(ctx, path);
    try {
      await zip(ctx, rows, output.temp);
      output.check();
      renameSync(output.temp, output.dest);
      return output.dest;
    } catch {
      if (lstatSync(output.temp, { throwIfNoEntry: false })) unlinkSync(output.temp);
      failed();
    }
  } catch {
    failed();
  }
}
