import * as z from 'zod';
import type { ConnectorFile } from '../../knowledge';
import { parse } from './identity';
import { CursorReset, fileLimit, post, type Client } from './request';
import { bound, incomplete, pages } from './pages';
import type { Selection } from './snapshot';

export const dropboxId = z.string().regex(/^id:[A-Za-z0-9_-]{1,256}$/);
const name = z.string().min(1).max(512);
const entry = z.discriminatedUnion('.tag', [
  z.object({ '.tag': z.literal('file'), id: dropboxId, name, size: z.int().nonnegative() }),
  z.object({ '.tag': z.literal('folder'), id: dropboxId, name }),
  z.object({ '.tag': z.literal('deleted') }),
]);
const listing = z.object({
  entries: z.array(entry),
  cursor: z.string().min(1).max(8192),
  has_more: z.boolean(),
});
const mime = new Map([
  ['txt', 'text/plain'],
  ['html', 'text/html'],
  ['md', 'text/markdown'],
  ['pdf', 'application/pdf'],
  ['csv', 'text/csv'],
  ['json', 'application/json'],
]);
async function list(c: Client, path: string, recursive: boolean, start?: string) {
  if (path) parse(dropboxId, path);
  return pages(start, async (cursor) => {
    const response = cursor
      ? await c.json('/2/files/list_folder/continue', post({ cursor }))
      : await c.json('/2/files/list_folder', post({ path, recursive, include_deleted: false }));
    const data = parse(listing, response.data);
    return { items: data.entries, next: data.has_more ? data.cursor : undefined, end: data.cursor };
  });
}
export async function browse(c: Client, path = '') {
  const { items } = await list(c, path, false);
  return items
    .filter((f) => f['.tag'] !== 'deleted')
    .map((f) => ({
      externalId: f['.tag'] === 'file' ? 'file:' + f.id : f.id,
      name: f.name,
      kind: f['.tag'],
    }));
}
export async function snapshot(c: Client, selection: Selection, tokens?: string[]) {
  const folders = selection.filter((s) => !s.externalId.startsWith('file:'));
  const next: string[] = [];
  if (folders.length === selection.length && tokens?.length === folders.length) {
    for (const [i, folder] of folders.entries()) {
      const delta = await list(c, folder.externalId, true, tokens[i]).catch((error: unknown) => {
        if (error instanceof CursorReset) return undefined;
        throw error;
      });
      if (!delta || delta.items.length) break;
      next.push(delta.end ?? incomplete());
    }
    if (next.length === folders.length) return { tokens: next, files: [], unchanged: true };
  }
  const files = new Map<string, ConnectorFile>();
  function add(f: z.infer<typeof entry>) {
    if (f['.tag'] !== 'file') return;
    const ext = f.name.toLowerCase().split('.').at(-1) ?? '';
    files.set(f.id, {
      externalId: f.id,
      name: f.name,
      mime: mime.get(ext) ?? 'application/octet-stream',
    });
    bound(files.size);
  }
  const checkpoints: string[] = [];
  for (const { externalId } of selection) {
    if (externalId.startsWith('file:')) {
      const id = parse(dropboxId, externalId.slice(5));
      const file = parse(entry, (await c.json('/2/files/get_metadata', post({ path: id }))).data);
      if (file['.tag'] !== 'file' || file.id !== id) incomplete();
      add(file);
    } else {
      const snapshot = await list(c, externalId, true);
      for (const f of snapshot.items) add(f);
      checkpoints.push(snapshot.end ?? incomplete());
    }
  }
  return { tokens: checkpoints, files: [...files.values()], unchanged: false };
}
export async function readFile(c: Client, id: string) {
  const args = JSON.stringify({ path: parse(dropboxId, id) });
  const { bytes } = await c.send(
    '/2/files/download',
    { host: 'content.dropboxapi.com', method: 'POST', headers: { 'Dropbox-API-Arg': args } },
    fileLimit,
  );
  return { bytes };
}
