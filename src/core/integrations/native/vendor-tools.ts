import { boards, boardCard } from './trello';
import { post, fileLimit } from './request';
import { deliver, fileResult } from './files';
import { parse } from './identity';
import { readFile as dropboxRead } from './dropbox';
import * as z from 'zod';
import { identifier, label } from './identity';
import { extra, page, words } from './validation';
import { operation, created, slug } from './operation';
import { driveId, browse as driveBrowse } from './drive';
import { dropboxId, browse as dropboxBrowse } from './dropbox';
import { KodaError } from '../../kernel';
const named = z.object({ id: identifier, name: label });
const listing = z.array(
  z.object({ externalId: z.string(), name: z.string(), kind: z.enum(['file', 'folder']) }),
);
const text = z.string().max(100_000);
const boundary = 'koda-multipart-drive-upload';
const name = label.refine((v) => !v.includes('/'));
export const trelloTools = {
  ...boards,
  list_boards: operation(
    z.strictObject({}),
    z.array(named.extend({ desc: extra(words), shortUrl: extra(page) })),
    async (c) => (await c.json('/1/members/me/boards')).data,
  ),
  create_card: operation(
    z.strictObject({ idList: slug, name: label }),
    boardCard,
    async (c, a) => (await c.json('/1/cards?' + new URLSearchParams(a), { method: 'POST' })).data,
    (d) => d.id,
  ),
};
const driveFile = z.object({ id: driveId, name: label, mimeType: label });
/** What a person needs to know a file again. Not asked for by the connector of the knowledge. */
const foundFile = driveFile.extend({
  webViewLink: extra(page),
  thumbnailLink: extra(page),
  modifiedTime: extra(label),
  size: extra(label),
  owners: extra(z.array(z.object({ displayName: label }))),
});
const file = { id: driveId };
export const driveTools = {
  search: operation(
    z.strictObject({ query: label, pageToken: z.string().min(1).max(4096).optional() }),
    z.object({
      files: z.array(foundFile),
      nextPageToken: z.string().optional(),
      incompleteSearch: z.boolean().optional(),
    }),
    async (c, a) => {
      const query = new URLSearchParams({
        q: a.query,
        fields:
          'nextPageToken,incompleteSearch,' +
          'files(id,name,mimeType,webViewLink,thumbnailLink,modifiedTime,size,owners(displayName))',
        ...(a.pageToken ? { pageToken: a.pageToken } : {}),
      });
      return (await c.json('/drive/v3/files?' + query)).data;
    },
  ),
  read_file: operation(z.strictObject(file), fileResult, async (c, a) => {
    const path = '/drive/v3/files/' + a.id;
    const data = parse(
      driveFile.extend({ id: z.literal(a.id) }),
      (await c.json(path + '?fields=id,name,mimeType')).data,
    );
    const exportTypes = new Map([
      ['document', 'text/plain'],
      ['presentation', 'text/plain'],
      ['spreadsheet', 'text/csv'],
    ]);
    const format = data.mimeType.startsWith('application/vnd.google-apps.')
      ? exportTypes.get(data.mimeType.split('.').at(-1) ?? '')
      : undefined;
    const response = await c.send(
      path + (format ? '/export?mimeType=' + encodeURIComponent(format) : '?alt=media'),
      {},
      format ? 10000000 : fileLimit,
    );
    return deliver(c, response.bytes, data.name, format ?? data.mimeType);
  }),
  update_file: operation(
    z.strictObject({ ...file, text }),
    created,
    async (c, a) =>
      (
        await c.json('/upload/drive/v3/files/' + a.id + '?uploadType=media', {
          method: 'PATCH',
          body: a.text,
          headers: { 'Content-Type': 'text/plain' },
        })
      ).data,
  ),
  share: operation(
    z.strictObject({
      ...file,
      emailAddress: z.email(),
      role: z.enum(['reader', 'commenter', 'writer']),
    }),
    created,
    async (c, a) =>
      (
        await c.json(
          '/drive/v3/files/' + a.id + '/permissions?sendNotificationEmail=false',
          post({ type: 'user', role: a.role, emailAddress: a.emailAddress }),
        )
      ).data,
    (d) => d.id,
  ),

  list_folder: operation(z.strictObject({ parent: driveId.optional() }), listing, (c, a) =>
    driveBrowse(c, a.parent),
  ),
  upload_file: operation(
    z.strictObject({ name, text, parent: driveId.optional() }),
    created,
    async (c, a) => {
      if (a.text.includes(boundary) || a.name.includes(boundary))
        throw new KodaError('tool.invalid_input');
      const metadata = { name: a.name, ...(a.parent ? { parents: [a.parent] } : {}) };
      const body = [
        '--' + boundary,
        'Content-Type: application/json; charset=UTF-8',
        '',
        JSON.stringify(metadata),
        '--' + boundary,
        'Content-Type: text/plain; charset=UTF-8',
        '',
        a.text,
        '--' + boundary + '--',
        '',
      ].join('\r\n');
      return (
        await c.json('/upload/drive/v3/files?uploadType=multipart', {
          method: 'POST',
          headers: { 'Content-Type': 'multipart/related; boundary=' + boundary },
          body,
        })
      ).data;
    },
    (d) => d.id,
  ),
};
const selected = z.strictObject({ path: dropboxId });
const hit = z.object({
  metadata: z.object({
    metadata: named.extend({
      path_display: extra(z.string().max(4096)),
      size: extra(z.int()),
      server_modified: extra(label),
    }),
  }),
});
export const dropboxTools = {
  search: operation(
    z.strictObject({ query: label, cursor: z.string().min(1).max(8192).optional() }),
    z.object({ matches: z.array(hit), has_more: z.boolean(), cursor: z.string().optional() }),
    async (c, a) =>
      (
        await c.json(
          '/2/files/' + (a.cursor ? 'search/continue_v2' : 'search_v2'),
          post(a.cursor ? { cursor: a.cursor } : { query: a.query }),
        )
      ).data,
  ),
  read_file: operation(selected, fileResult, async (c, a) => {
    const f = parse(
      named.extend({ id: z.literal(a.path), '.tag': z.literal('file') }),
      (await c.json('/2/files/get_metadata', post(a))).data,
    );
    const { bytes } = await dropboxRead(c, a.path);
    return deliver(
      c,
      bytes,
      f.name,
      /\.(txt|csv|md|html)$/i.test(f.name) ? 'text/plain' : 'application/octet-stream',
    );
  }),
  create_shared_link: operation(
    selected,
    z.object({ url: z.url({ protocol: /^https$/ }) }),
    async (c, a) => (await c.json('/2/sharing/create_shared_link_with_settings', post(a))).data,
  ),
  delete: operation(
    selected,
    z.object({ metadata: named }),
    async (c, a) => (await c.json('/2/files/delete_v2', post(a))).data,
  ),

  list_folder: operation(z.strictObject({ path: dropboxId.optional() }), listing, (c, a) =>
    dropboxBrowse(c, a.path),
  ),
  upload: operation(
    z.strictObject({ path: z.string().regex(/^\/[a-zA-Z0-9_. -]{1,255}$/), text }),
    named,
    async (c, a) => {
      const headers = {
        'Dropbox-API-Arg': JSON.stringify({ path: a.path, mode: 'add' }),
        'Content-Type': 'application/octet-stream',
      };
      return (
        await c.json('/2/files/upload', {
          method: 'POST',
          host: 'content.dropboxapi.com',
          headers,
          body: a.text,
        })
      ).data;
    },
    (d) => d.id,
  ),
};
