import * as z from 'zod';
import { fileResult, deliver } from './files';
import type { ConnectorFile, Listing } from '../../knowledge';
import { denied } from './auth';
import { parse } from './identity';
import { operation } from './operation';
import { bound, incomplete, pages } from './pages';
import { post, type Client, CursorReset } from './request';
import type { Selection } from './snapshot';

const root = '/v1.0';
const id = z.string().regex(/^[a-zA-Z0-9_!~-]{1,512}$/);
const site = z
  .string()
  .regex(/^[a-zA-Z0-9_,.-]{1,512}$/)
  .refine((v) => v !== '.' && v !== '..');
const name = z.string().min(1).max(512);
const drive = z.object({ id, name });
const item = drive.extend({
  folder: z.object({}).optional(),
  file: z.object({ mimeType: z.string().min(1).max(256) }).optional(),
  parentReference: z.object({ driveId: id.optional() }).optional(),
});
const reference = z.tuple([z.enum(['drive', 'folder', 'file']), id, id]);
const link = z.string().min(1).max(8192).optional();
const envelope = z.object({ '@odata.nextLink': link, '@odata.deltaLink': link });
function decode(externalId: string) {
  const [kind, drive, item] = parse(reference, externalId.split(':'));
  if (kind === 'drive' && item !== 'root') return incomplete();
  return { kind, drive, item };
}
function suffix(raw: string | undefined, base: string) {
  if (!raw) return;
  if (!URL.canParse(raw)) return denied();
  const url = new URL(raw);
  if (
    url.username ||
    url.password ||
    url.hash ||
    url.origin + url.pathname !== 'https://graph.microsoft.com' + base.split('?')[0] ||
    !url.search
  )
    return denied();
  for (const key of url.searchParams.keys()) {
    if (key === 'search' && base.endsWith('?search=*') && url.searchParams.get(key) === '*')
      continue;
    if (!['token', '$skiptoken', '$deltatoken', '$skip'].includes(key.toLowerCase()))
      return denied();
  }
  if (base.includes('?')) {
    if (url.searchParams.getAll('search').length !== 1) return denied();
    url.searchParams.delete('search');
    return '&' + url.search.slice(1);
  }
  return url.search;
}
async function listing<T>(c: Client, base: string, schema: z.ZodType<T>, start?: string) {
  const page = envelope.extend({ value: z.array(schema) });
  if (start && suffix(c.origin + base + start, base) !== start) return denied();
  return pages(start, async (token) => {
    const data = parse(page, (await c.json(base + (token ?? ''))).data);
    return {
      items: data.value,
      next: suffix(data['@odata.nextLink'], base),
      end: suffix(data['@odata.deltaLink'], base),
    };
  });
}
function path(drive: string, item: string) {
  return root + '/drives/' + drive + (item === 'root' ? '/root' : '/items/' + item);
}
function project(drive: string, data: z.infer<typeof item>) {
  if (data.parentReference?.driveId && data.parentReference.driveId !== drive) return denied();
  if (!!data.folder === !!data.file) return incomplete();
  const kind = data.folder ? ('folder' as const) : ('file' as const);
  return { kind, name: data.name, externalId: kind + ':' + drive + ':' + data.id };
}
async function children(c: Client, drive: string, folder: string) {
  return (await listing(c, path(drive, folder) + '/children', item)).items;
}
async function siteDrives(c: Client, raw: string): Promise<Listing> {
  const { items } = await listing(c, root + '/sites/' + parse(site, raw) + '/drives', drive);
  return items.map((d) => ({ externalId: 'drive:' + d.id + ':root', name: d.name, kind: 'drive' }));
}
async function folderEntries(c: Client, drive: string, folder: string) {
  return (await children(c, drive, folder)).map((d) => project(drive, d));
}
export async function browse(c: Client, parent?: string, sharepoint = false) {
  if (sharepoint && !parent) {
    const result = await listing(
      c,
      root + '/sites?search=*',
      z.object({ id: site, displayName: name }),
    );
    return result.items.map((d) => ({
      externalId: d.id,
      kind: 'site' as const,
      name: d.displayName,
    }));
  }
  if (sharepoint && parent && !parent.includes(':')) return siteDrives(c, parent);
  if (parent) {
    const ref = decode(parent);
    if (ref.kind === 'file') return incomplete();
    return folderEntries(c, ref.drive, ref.item);
  }
  const me = parse(z.object({ id }), (await c.json(root + '/me/drive')).data);
  return folderEntries(c, me.id, 'root');
}
const output = z.array(
  z.object({ externalId: z.string(), name, kind: z.enum(['folder', 'file', 'drive']) }),
);
const ref = { drive: id, item: id };
const hit = z.object({
  resource: z.object({ id, name, parentReference: z.object({ driveId: id }) }),
});
export const graphTools = {
  search: operation(
    z.strictObject({ query: name, from: z.int().nonnegative().default(0) }),
    z.object({
      value: z.array(
        z.object({
          hitsContainers: z.array(
            z.object({ hits: z.array(hit).optional(), moreResultsAvailable: z.boolean() }),
          ),
        }),
      ),
    }),
    async (c, a) =>
      (
        await c.json(
          root + '/search/query',
          post({
            requests: [
              {
                entityTypes: ['driveItem'],
                query: { queryString: a.query },
                from: a.from,
                size: 50,
              },
            ],
          }),
        )
      ).data,
  ),
  read_file: operation(z.strictObject(ref), fileResult, async (c, a) => {
    const file = await fetchItem(c, a.drive, a.item);
    return deliver(c, file.bytes, file.name, file.mime);
  }),
  upload: operation(
    z.strictObject({
      drive: id,
      folder: id,
      name: name.refine((n) => !/[\\/:?#]/.test(n) && n !== '.' && n !== '..'),
      text: z.string().max(100000),
    }),
    z.object({ id, name }),
    async (c, a) =>
      (
        await c.json(path(a.drive, a.folder) + ':/' + encodeURIComponent(a.name) + ':/content', {
          method: 'PUT',
          body: a.text,
          headers: { 'Content-Type': 'text/plain' },
        })
      ).data,
    (d) => d.id,
  ),
  create_sharing_link: operation(
    z.strictObject(ref),
    z.object({ id, link: z.object({ webUrl: z.url({ protocol: /^https$/ }) }) }),
    async (c, a) =>
      (
        await c.json(
          path(a.drive, a.item) + '/createLink',
          post({ type: 'view', scope: 'organization' }),
        )
      ).data,
  ),
  delete: operation(
    z.strictObject(ref),
    z.strictObject({}),
    async (c, a) => (await c.json(path(a.drive, a.item), { method: 'DELETE' })).data,
  ),

  list_drive_folder: operation(
    z.strictObject({ drive: id, folder: id.default('root') }),
    output,
    (c, a) => folderEntries(c, a.drive, a.folder),
  ),
  list_site_folder: operation(z.strictObject({ site }), output, (c, a) => siteDrives(c, a.site)),
};
async function enumerate(c: Client, selection: Selection) {
  const files = new Map<string, ConnectorFile>();
  const pending = new Set(selection.map((s) => s.externalId));
  function add(drive: string, data: z.infer<typeof item>) {
    const { externalId, name } = project(drive, data);
    if (data.file) files.set(externalId, { externalId, name, mime: data.file.mimeType });
    else pending.add(externalId);
    bound(files.size + pending.size);
  }
  for (const raw of pending) {
    const ref = decode(raw);
    if (ref.kind === 'file') {
      const data = parse(item, (await c.json(path(ref.drive, ref.item))).data);
      if (data.id !== ref.item || !data.file) return incomplete();
      add(ref.drive, data);
    } else for (const data of await children(c, ref.drive, ref.item)) add(ref.drive, data);
  }
  return [...files.values()];
}
async function delta(c: Client, drive: string, token?: string) {
  const base = path(drive, 'root') + '/delta';
  const changes = z.object({ id, deleted: z.object({}).optional() });
  try {
    return await listing(c, base, changes, token);
  } catch (e) {
    if (!(e instanceof CursorReset) || !token) throw e;
    return { ...(await listing(c, base, changes)), reset: true };
  }
}
export async function snapshot(c: Client, selection: Selection, tokens?: string[]) {
  const drives = [...new Set(selection.map((s) => decode(s.externalId).drive))];
  let changed = tokens?.length !== drives.length;
  const next: string[] = [];
  for (const [index, drive] of drives.entries()) {
    const result = await delta(c, drive, tokens?.[index]);
    if (result.items.length || 'reset' in result) changed = true;
    next.push(result.end ?? incomplete());
  }
  return { files: changed ? await enumerate(c, selection) : [], tokens: next, unchanged: !changed };
}
export async function readFile(c: Client, raw: string) {
  const ref = decode(raw);
  if (ref.kind !== 'file') return incomplete();
  const { bytes } = await fetchItem(c, ref.drive, ref.item);
  return { bytes };
}

async function fetchItem(c: Client, drive: string, key: string) {
  const data = parse(
    item.extend({
      webUrl: z.url({ protocol: /^https$/ }),
      '@microsoft.graph.downloadUrl': z.url({ protocol: /^https$/ }),
    }),
    (await c.json(path(drive, key))).data,
  );
  if (data.id !== key || !data.file || data.parentReference?.driveId !== drive) return denied();
  return {
    name: data.name,
    mime: data.file.mimeType,
    bytes: await c.download(data['@microsoft.graph.downloadUrl'], data.webUrl),
  };
}
