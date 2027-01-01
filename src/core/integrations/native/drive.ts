import * as z from 'zod';
import { readZipBytes } from '../../storage';
import type { ConnectorFile } from '../../knowledge';
import { fileLimit, type Client } from './request';
import { parse } from './identity';
import { bound, incomplete, pages } from './pages';
import type { Selection } from './snapshot';

const base = '/drive/v3/';
const fields = 'id,name,parents,mimeType,modifiedTime,version,trashed,size';
const folder = 'application/vnd.google-apps.folder';
export const driveId = z.string().regex(/^[a-zA-Z0-9_-]{1,256}$/);
const token = z.string().min(1).max(8192);
const file = z.object({
  id: driveId,
  name: z.string().max(512),
  mimeType: z.string().min(1).max(256),
  trashed: z.boolean().optional(),
});
const list = z.object({
  files: z.array(file),
  nextPageToken: token.optional(),
  incompleteSearch: z.boolean().optional(),
});
const delta = z.object({
  changes: z.array(z.object({ fileId: driveId, removed: z.boolean().optional() })),
  nextPageToken: token.optional(),
  newStartPageToken: token.optional(),
});
function query(path: string, params: Record<string, string>) {
  return base + path + '?' + new URLSearchParams(params);
}
async function children(c: Client, parent: string) {
  const q = "'" + parse(driveId, parent) + "' in parents and trashed = false";
  const result = await pages(undefined, async (pageToken) => {
    const url = query('files', {
      q,
      fields: 'nextPageToken,incompleteSearch,files(' + fields + ')',
      ...(pageToken ? { pageToken } : {}),
    });
    const page = parse(list, (await c.json(url)).data);
    if (page.incompleteSearch) incomplete();
    return { items: page.files, next: page.nextPageToken };
  });
  return result.items.filter((f) => !f.trashed);
}
export async function browse(c: Client, parent = 'root') {
  return (await children(c, parent)).map((f) => ({
    externalId: f.mimeType === folder ? f.id : 'file:' + f.id,
    name: f.name,
    kind: f.mimeType === folder ? ('folder' as const) : ('file' as const),
  }));
}
async function enumerate(c: Client, selection: Selection) {
  const folders = new Set<string>();
  const files = new Map<string, ConnectorFile>();
  function add(f: z.infer<typeof file>) {
    if (f.trashed) return;
    if (f.mimeType === folder) folders.add(f.id);
    else
      files.set(f.id, {
        externalId: ['text/html', 'text/csv', 'text/plain'].includes(f.mimeType)
          ? 'media:' + f.id
          : f.id,
        name: f.name,
        mime: f.mimeType,
      });
    bound(files.size + folders.size);
  }
  for (const entry of selection) {
    if (entry.externalId.startsWith('file:')) {
      const id = parse(driveId, entry.externalId.slice(5));
      const f = parse(file, (await c.json(query('files/' + id, { fields }))).data);
      if (f.id !== id) incomplete();
      add(f);
    } else folders.add(entry.externalId);
  }
  for (const id of folders) {
    for (const f of await children(c, id)) add(f);
  }
  return [...files.values()];
}
export async function snapshot(c: Client, selection: Selection, tokens?: string[]) {
  let next = tokens?.[0];
  if (next) {
    const result = await pages(next, async (page) => {
      const url = query('changes', {
        pageToken: page ?? incomplete(),
        fields: 'nextPageToken,newStartPageToken,changes(fileId,removed)',
      });
      const data = parse(delta, (await c.json(url)).data);
      return { items: data.changes, next: data.nextPageToken, end: data.newStartPageToken };
    });
    next = result.end ?? incomplete();
    if (!result.items.length) return { files: [], tokens: [next], unchanged: true };
  } else {
    next = parse(
      z.object({ startPageToken: token }),
      (await c.json(base + 'changes/startPageToken')).data,
    ).startPageToken;
  }
  return { files: await enumerate(c, selection), tokens: [next], unchanged: false };
}
export async function readFile(c: Client, raw: string, mime: string) {
  const id = parse(driveId, raw.replace(/^media:/, ''));
  const type = mime === 'text/html' ? 'application/zip' : mime;
  const exporting =
    !raw.startsWith('media:') && ['text/html', 'text/csv', 'text/plain'].includes(mime);
  const url = exporting
    ? query('files/' + id + '/export', { mimeType: type })
    : query('files/' + id, { alt: 'media' });
  const { bytes } = await c.send(url, {}, exporting ? 10_000_000 : fileLimit);
  if (!exporting || type !== 'application/zip') return { bytes };
  const entries = await readZipBytes(bytes, c.signal, {
    maxFileBytes: fileLimit,
    maxTotalBytes: fileLimit,
    maxFiles: 500,
  });
  const html = entries.filter((e) => /\.html?$/i.test(e.name));
  if (html.length !== 1) return incomplete();
  return { bytes: html[0]!.bytes };
}
