import { download } from './downloads';
import { json } from './protocol';
import { DiffFileSchema } from '@koda/contracts/entities/code';
import type * as z from 'zod';
import { all } from './pages';
import type { Client } from './client';
import { fail, parse, row, text, wrap, type Row } from './protocol';
type File = z.infer<typeof DiffFileSchema>;
export function hunks(patch: string) {
  const result: File['hunks'] = [];
  let old = 0,
    fresh = 0;
  for (const s of patch.split('\n')) {
    const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(s);
    if (match) {
      old = Number(match[1]);
      fresh = Number(match[2]);
      result.push({ header: s, lines: [] });
      continue;
    }
    const h = result.at(-1);
    if (!h || !s || s[0] === '\\') continue;
    if (!['+', '-', ' '].includes(s[0] ?? '')) fail();
    h.lines.push({
      kind: s[0] === '+' ? 'add' : s[0] === '-' ? 'del' : 'context',
      content: s.slice(1),
      ...(s[0] !== '+' ? { oldNumber: old++ } : {}),
      ...(s[0] !== '-' ? { newNumber: fresh++ } : {}),
    });
  }
  return result;
}
/** The files of one patch. Git ends a line at `\n` alone, so a carriage return in a text starts none. */
export const patchesOf = (patch: string): string[] => patch.split(/(?:^|\n)diff --git /).slice(1);

function file(v: Row, patch: string) {
  const path = text(v.filename ?? v.new_path ?? (v.new ? row(v.new).path : row(v.old).path));
  const previous = v.previous_filename ?? v.old_path ?? (v.old ? row(v.old).path : null);
  const status =
    v.status === 'removed' || v.deleted_file
      ? 'deleted'
      : v.new_file
        ? 'added'
        : v.renamed_file
          ? 'renamed'
          : (v.status ?? 'modified');
  const chunks = hunks(patch),
    lines = chunks.flatMap((h) => h.lines);
  return parse(DiffFileSchema, {
    path,
    status: status === 'copied' ? 'added' : status,
    language: path.split('.').at(-1)?.slice(0, 128) ?? '',
    ...(previous && previous !== path ? { previousPath: previous } : {}),
    added: v.additions ?? v.lines_added ?? lines.filter((l) => l.kind === 'add').length,
    removed: v.deletions ?? v.lines_removed ?? lines.filter((l) => l.kind === 'del').length,
    hunks: chunks,
    ...(v.too_large || v.collapsed || !patch ? { truncated: true } : {}),
  });
}
async function redirected(c: Client, path: string, raw: boolean) {
  const res = await c.request(path, { raw, location: true });
  if (res.status === 200) return res.data;
  const u = URL.parse(text(res.data), c.root.origin);
  const expected = c.root.base + path.slice(path.lastIndexOf('/')) + '/';
  if (!u || !/^([a-f0-9]{12,64})(?:\.\.[a-f0-9]{12,64})?$/.test(u.pathname.slice(expected.length)))
    fail('integrations.host_not_allowed');
  if (
    u.origin !== c.root.origin ||
    u.username ||
    u.password ||
    u.hash ||
    !u.pathname.startsWith(c.root.base + path.slice(path.lastIndexOf('/')) + '/')
  )
    fail('integrations.host_not_allowed');
  const result = await download(c, u);
  return raw ? result : json(result.toString('utf8'));
}
export async function files(c: Client, n: number) {
  const path = c.pulls + '/' + n;
  if (!c.bb)
    return (await all(c, path + (c.gh ? '/files' : '/diffs'))).map((v) =>
      file(v, wrap(v.patch ?? v.diff)),
    );
  const raw = await redirected(c, path + '/diff', true);
  if (!Buffer.isBuffer(raw)) fail();
  const patches = patchesOf(raw.toString('utf8'));
  const stats = row(await redirected(c, path + '/diffstat', false));
  if (!Array.isArray(stats.values) || stats.next || stats.values.length !== patches.length) fail();
  return stats.values.map((v: unknown, i: number) => {
    const f = file(row(v), patches[i] ?? '');
    if (!patches[i]?.split('\n')[0]?.endsWith(' b/' + f.path)) fail();
    return f;
  });
}
export function context(
  list: File[],
  note: { path?: string | undefined; line?: number | undefined; side?: string | undefined },
) {
  if (!note.path || !note.line) return [];
  for (const f of list) {
    if (f.path !== note.path && !(note.side === 'old' && f.previousPath === note.path)) continue;
    for (const h of f.hunks) {
      const index = h.lines.findIndex(
        (l) => (note.side === 'old' ? l.oldNumber : l.newNumber) === note.line,
      );
      if (index >= 0) {
        const start = Math.max(0, Math.min(index - 1, h.lines.length - 3));
        return h.lines.slice(start, start + 3).map((l) => l.content);
      }
    }
  }
  return fail('forge.line_outdated');
}
