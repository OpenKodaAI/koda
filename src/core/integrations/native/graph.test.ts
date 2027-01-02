import { it, expect } from 'vitest';
import { fixture, github } from './fixture';
const ctx = { ...github, integrationId: 'microsoft' };
const signal = new AbortController().signal;
const root = 'https://graph.microsoft.com/v1.0';
const delta = root + '/drives/d1/root/delta';
const item = {
  id: 'f1',
  name: 'Notes',
  file: { mimeType: 'text/plain' },
  parentReference: { driveId: 'd1' },
  extra: ctx.token,
};
const scope = [{ name: 'Work', externalId: 'folder:d1:work' }];
it('L16 AC 27: Graph folder browsing isolates each drive and rejects preauthenticated redirects', async () => {
  const { native, requests } = fixture([
    Response.json({ id: 'd1' }),
    Response.json({ value: [item] }),
    Response.redirect('https://files.example.invalid/?credential=fixture'),
  ]);
  const files = await native.browse(ctx, { brand: 'onedrive', accountId: 'acc_account' });
  expect(files).toEqual([{ externalId: 'file:d1:f1', name: 'Notes', kind: 'file' }]);
  expect(requests[0]?.url).toBe(root + '/me/drive');
  expect(requests[1]?.url).toBe(root + '/drives/d1/root/children');
  await expect(native.readFile(ctx, 'file:d1:f1', 'text/plain', signal)).rejects.toMatchObject({
    code: 'integrations.host_not_allowed',
  });
  expect(requests[2]?.url).toBe(root + '/drives/d1/items/f1');
  expect(requests).toHaveLength(3);
});
it('L16 AC 27: drive deltas preserve opaque cursors and reconcile on a gone cursor', async () => {
  const { native, requests } = fixture([
    Response.json({ value: [], '@odata.nextLink': delta + '?token=next' }),
    Response.json({ value: [], '@odata.deltaLink': delta + '?token=fresh' }),
    Response.json({ value: [item] }),
    Response.json({ value: [], '@odata.deltaLink': delta + '?token=again' }),
    new Response(null, { status: 410 }),
    Response.json({ value: [], '@odata.deltaLink': delta + '?token=reset' }),
    Response.json({ value: [] }),
  ]);
  const first = await native.changes(ctx, scope, undefined, signal);
  expect(first.files).toEqual([{ externalId: 'file:d1:f1', name: 'Notes', mime: 'text/plain' }]);
  expect(first.cursor).not.toContain('https://');
  expect(requests[1]?.url).toBe(delta + '?token=next');
  expect(requests[2]?.url).toBe(root + '/drives/d1/items/work/children');
  const second = await native.changes(ctx, scope, first.cursor, signal);
  expect(second).toMatchObject({ files: [], removed: [] });
  expect(requests[3]?.url).toBe(delta + '?token=fresh');
  const third = await native.changes(ctx, scope, second.cursor, signal);
  expect(third.files).toEqual([]);
  expect(third.removed).toBeUndefined();
  expect(requests[5]?.url).toBe(delta);
});
it.each([
  'https://wrong.example.invalid/path',
  root + '/me/messages?token=next',
  delta + '?access_token=forbidden',
])('L16 AC 27: blocks foreign Graph cursors %#', async (next) => {
  const { native, requests } = fixture([Response.json({ value: [], '@odata.nextLink': next })]);
  await expect(native.changes(ctx, scope, undefined, signal)).rejects.toMatchObject({
    code: 'integrations.host_not_allowed',
  });
  expect(requests).toHaveLength(1);
});
it('L16 AC 27: known SharePoint sites browse only their returned drives', async () => {
  const { native, requests } = fixture([
    Response.json({ value: [{ id: 'd', name: 'Documents', secret: github.token }] }),
    Response.json({ value: [] }),
  ]);
  expect((await native.execute(ctx, 'list_site_folder', { site: 'site-id' })).data).toEqual([
    { externalId: 'drive:d:root', name: 'Documents', kind: 'drive', drive: 'd', item: 'root' },
  ]);
  expect(requests[0]?.url).toBe(root + '/sites/site-id/drives');
  expect(
    (await native.execute(ctx, 'list_drive_folder', { drive: 'd', folder: 'work' })).data,
  ).toEqual([]);
  expect(requests[1]?.url).toBe(root + '/drives/d/items/work/children');
});

it('L16 AC 27: a different drive cannot populate a selected folder', async () => {
  const { native } = fixture([
    Response.json({ value: [{ ...item, parentReference: { driveId: 'other' } }] }),
  ]);
  await expect(
    native.browse(ctx, { accountId: 'acc_account', brand: 'onedrive', parentId: 'folder:d1:work' }),
  ).rejects.toMatchObject({ code: 'integrations.host_not_allowed' });
});
it('L16 AC 27 discovers sites and separates account credentials from the downloaded file', async () => {
  const tenant = 'https://tenant.sharepoint.com';
  const meta = {
    ...item,
    webUrl: tenant + '/sites/docs/a.txt',
    '@microsoft.graph.downloadUrl':
      tenant + '/sites/docs/_layouts/15/download.aspx?UniqueId=a&tempauth=mock',
  };
  const { native, requests } = fixture([
    Response.json({ value: [{ id: 'site', displayName: 'Docs' }] }),
    Response.json(meta),
    new Response('file'),
    Response.json({ ...meta, webUrl: 'https://other.sharepoint.com' }),
  ]);
  expect(await native.browse(ctx, { accountId: 'acc_account', brand: 'sharepoint' })).toEqual([
    { kind: 'site', externalId: 'site', name: 'Docs' },
  ]);
  expect((await native.readFile(ctx, 'file:d1:f1', 'text/plain', signal)).bytes.toString()).toBe(
    'file',
  );
  expect(requests[2]?.headers.has('authorization')).toBe(false);
  expect(requests[2]?.redirect).toBe('manual');
  await expect(native.readFile(ctx, 'file:d1:f1', 'text/plain', signal)).rejects.toMatchObject({
    code: 'integrations.host_not_allowed',
  });
  expect(requests).toHaveLength(4);
});
