import * as z from 'zod';
import { KodaError } from '../../kernel';
import { deliver, fileResult } from './files';
import {
  children,
  driveItem,
  fetchItem,
  graphId,
  graphName,
  graphSite,
  itemPath,
  project,
  siteDrives,
} from './graph';
import { query, root } from './graph-shape';
import { parse } from './identity';
import { operation } from './operation';
import { post, type Client } from './request';

const details = { ...driveItem.shape, parentReference: z.object({ driveId: graphId }) };
const hit = z.object(details);
function shape(drive: string, d: Omit<z.infer<typeof driveItem>, 'parentReference'>) {
  return {
    drive,
    item: d.id,
    name: d.name,
    webUrl: d.webUrl,
    size: d.size,
    lastModifiedDateTime: d.lastModifiedDateTime,
    mimeType: d.file?.mimeType,
  };
}
const facts = {
  webUrl: driveItem.shape.webUrl,
  size: driveItem.shape.size,
  lastModifiedDateTime: driveItem.shape.lastModifiedDateTime,
  mimeType: z.string().optional(),
};
const results = z.object({
  items: z.array(
    z.object({
      drive: graphId,
      item: graphId,
      name: graphName,
      kind: z.enum(['folder', 'file']).optional(),
      ...facts,
    }),
  ),
  more: z.boolean(),
});
const entries = z.array(
  z.object({
    externalId: z.string(),
    kind: z.enum(['folder', 'file', 'drive']),
    name: graphName,
    drive: graphId,
    item: graphId,
    ...facts,
  }),
);
const pageSize = 50;
const mostFound = 200;
/** Microsoft Search serves the accounts of a company. A personal account has only its own OneDrive. */
async function personal(c: Client) {
  const drive = z.object({ driveType: z.string().max(64).optional() });
  try {
    return (
      parse(drive, (await c.json(root + '/me/drive' + query({ $select: 'id,driveType' }))).data)
        .driveType === 'personal'
    );
  } catch (error) {
    // A company can use SharePoint without a OneDrive for each person.
    if (error instanceof KodaError && error.code === 'integrations.api_credential_invalid')
      return false;
    throw error;
  }
}
async function searchOwn(c: Client, text: string, from: number) {
  const wanted = encodeURIComponent(text.replaceAll("'", "''"));
  const path = root + "/me/drive/root/search(q='" + wanted + "')" + query({ $top: '' + mostFound });
  const { value } = parse(z.object({ value: z.array(hit) }), (await c.json(path)).data);
  return {
    found: value.slice(from, from + pageSize),
    more: value.length > from + pageSize,
  };
}
const answers = z.object({
  value: z.array(
    z.object({
      hitsContainers: z.array(
        z.object({
          hits: z.array(z.object({ resource: hit })).optional(),
          moreResultsAvailable: z.boolean(),
        }),
      ),
    }),
  ),
});
async function searchAll(c: Client, text: string, from: number) {
  const requests = [
    { entityTypes: ['driveItem'], query: { queryString: text }, from, size: pageSize },
  ];
  const { data } = await c.json(root + '/search/query', post({ requests }));
  const containers = parse(answers, data).value.flatMap((answer) => answer.hitsContainers);
  return {
    found: containers.flatMap(({ hits }) => (hits ?? []).map(({ resource }) => resource)),
    more: containers.some((container) => container.moreResultsAvailable),
  };
}
const ref = { drive: graphId, item: graphId };

export const graphFileTools = {
  search: operation(
    z.strictObject({ query: graphName, from: z.int().nonnegative().default(0) }),
    results,
    async (c, a) => {
      const run = (await personal(c)) ? searchOwn : searchAll;
      const { found, more } = await run(c, a.query, a.from);
      const items = found.map((d) => ({
        ...shape(d.parentReference.driveId, d),
        ...(d.folder ? { kind: 'folder' } : d.file ? { kind: 'file' } : {}),
      }));
      return { items, more };
    },
  ),
  read_file: operation(z.strictObject(ref), fileResult, async (c, a) => {
    const file = await fetchItem(c, a.drive, a.item);
    return deliver(c, file.bytes, file.name, file.mime);
  }),
  upload: operation(
    z.strictObject({
      drive: graphId,
      folder: graphId,
      name: graphName.refine((n) => !/[\\/:?#]/.test(n) && n !== '.' && n !== '..'),
      text: z.string().max(100000),
    }),
    z.object({ id: graphId, name: graphName, webUrl: facts.webUrl, size: facts.size }),
    async (c, a) =>
      (
        await c.json(
          itemPath(a.drive, a.folder) + ':/' + encodeURIComponent(a.name) + ':/content',
          {
            method: 'PUT',
            body: a.text,
            headers: { 'Content-Type': 'text/plain' },
          },
        )
      ).data,
    (d) => d.id,
  ),
  create_sharing_link: operation(
    z.strictObject(ref),
    z.object({
      id: z.string().min(1).max(2048),
      link: z.object({ webUrl: z.url({ protocol: /^https$/ }) }),
    }),
    async (c, a) =>
      (
        await c.json(
          itemPath(a.drive, a.item) + '/createLink',
          post({ type: 'view', scope: 'organization' }),
        )
      ).data,
  ),
  delete: operation(
    z.strictObject(ref),
    z.strictObject({}),
    async (c, a) => (await c.json(itemPath(a.drive, a.item), { method: 'DELETE' })).data,
  ),
  list_drive_folder: operation(
    z.strictObject({ drive: graphId, folder: graphId.default('root') }),
    entries,
    async (c, a) =>
      (await children(c, a.drive, a.folder)).map((d) => ({
        ...shape(a.drive, d),
        ...project(a.drive, d),
      })),
  ),
  list_site_folder: operation(z.strictObject({ site: graphSite }), entries, async (c, a) =>
    (await siteDrives(c, a.site)).map(({ id, webUrl, ...rest }) => ({
      ...rest,
      ...{ drive: id, item: 'root', webUrl },
    })),
  ),
};
