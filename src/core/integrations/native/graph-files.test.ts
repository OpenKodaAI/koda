import { expect, it } from 'vitest';
import { fixture, github } from './fixture';

const ctx = { ...github, integrationId: 'microsoft' };
const root = 'https://graph.microsoft.com/v1.0';
const page = 'https://contoso.sharepoint.com/sites/docs/Plan.docx';
const mimeType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const file = {
  id: 'f1',
  name: 'Plan.docx',
  webUrl: page,
  size: 2048,
  lastModifiedDateTime: '2027-01-01T10:00:00Z',
  file: { mimeType },
  parentReference: { driveId: 'd1' },
};
const facts = {
  name: 'Plan.docx',
  webUrl: page,
  size: 2048,
  lastModifiedDateTime: '2027-01-01T10:00:00Z',
  mimeType,
};

it('L16 AC 27: searches every file of a company, with what a person needs to know a file again', async () => {
  const folder = { id: 'n1', name: 'Notes', folder: {}, parentReference: { driveId: 'd2' } };
  const { native, requests } = fixture([
    Response.json({ id: 'd1', driveType: 'business' }),
    Response.json({
      value: [
        {
          hitsContainers: [
            { hits: [{ resource: file }, { resource: folder }], moreResultsAvailable: true },
          ],
        },
      ],
    }),
  ]);
  const { data } = await native.execute(ctx, 'search', { query: 'plan', from: 50 });
  expect(data).toEqual({
    items: [
      { drive: 'd1', item: 'f1', kind: 'file', ...facts },
      { drive: 'd2', item: 'n1', kind: 'folder', name: 'Notes' },
    ],
    more: true,
  });
  expect(requests.map(({ method, url }) => method + ' ' + url)).toEqual([
    'GET ' + root + '/me/drive?$select=id%2CdriveType',
    'POST ' + root + '/search/query',
  ]);
  expect(await requests[1]?.json()).toEqual({
    requests: [{ entityTypes: ['driveItem'], query: { queryString: 'plan' }, from: 50, size: 50 }],
  });
});
it('L16 AC 27: searches the own OneDrive of a personal account, which Microsoft Search refuses', async () => {
  const value = Array.from({ length: 60 }, (_, n) => ({ ...file, id: 'f' + n }));
  const { native, requests } = fixture([
    Response.json({ id: 'd1', driveType: 'personal' }),
    Response.json({ value }),
  ]);
  const { data } = await native.execute(ctx, 'search', { query: "Ana's plan" });
  expect(data).toMatchObject({ more: true });
  expect((data as { items: unknown[] }).items).toHaveLength(50);
  expect(requests[1]?.url).toBe(root + "/me/drive/root/search(q='Ana''s%20plan')?$top=200");
});
it('L16 AC 27: a company without OneDrive still searches its SharePoint', async () => {
  const { native, requests } = fixture([
    new Response(null, { status: 404 }),
    Response.json({ value: [{ hitsContainers: [{ moreResultsAvailable: false }] }] }),
  ]);
  expect((await native.execute(ctx, 'search', { query: 'plan' })).data).toEqual({
    items: [],
    more: false,
  });
  expect(requests).toHaveLength(2);
});
it('L16 AC 27: lists a folder with its facts, and goes on without one that Graph sends wrongly', async () => {
  const odd = { ...file, id: 'f2', webUrl: 'javascript:alert(1)', size: 'large' };
  const { native } = fixture([Response.json({ value: [file, odd] })]);
  const { data } = await native.execute(ctx, 'list_drive_folder', { drive: 'd1' });
  expect(data).toEqual([
    { externalId: 'file:d1:f1', kind: 'file', drive: 'd1', item: 'f1', ...facts },
    {
      ...{ externalId: 'file:d1:f2', kind: 'file', drive: 'd1', item: 'f2', name: 'Plan.docx' },
      ...{ lastModifiedDateTime: facts.lastModifiedDateTime, mimeType },
    },
  ]);
});
it.each([
  ['https://onedrive.live.com/?id=f1', 'https://abc.files.1drv.com/y4m/Plan.docx', true],
  [
    'https://1drv.ms/w/f1',
    'https://my.microsoftpersonalcontent.com/personal/a/_layouts/15/download.aspx?tempauth=t',
    true,
  ],
  ['https://onedrive.live.com/?id=f1', 'https://files.example.com/Plan.docx', false],
  ['https://example.com/?id=f1', 'https://abc.files.1drv.com/y4m/Plan.docx', false],
  [
    'https://onedrive.live.com/?id=f1',
    'https://my.microsoftpersonalcontent.com/personal/a/_layouts/15/download.aspx',
    false,
  ],
])('L16 AC 27: a file of a personal OneDrive at %s comes from %s: %s', async (webUrl, url, ok) => {
  const text = { ...file, name: 'a.txt', file: { mimeType: 'text/plain' }, webUrl };
  const { native, requests } = fixture([
    Response.json({ ...text, '@microsoft.graph.downloadUrl': url }),
    new Response('words'),
  ]);
  const read = native.execute(ctx, 'read_file', { drive: 'd1', item: 'f1' });
  if (ok) {
    expect((await read).data).toEqual({ text: 'words' });
    expect(requests[1]?.headers.has('authorization')).toBe(false);
  } else {
    await expect(read).rejects.toMatchObject({ code: 'integrations.host_not_allowed' });
    expect(requests).toHaveLength(1);
  }
});
it('L16 AC 4: knows a person by the profile, with or without a mailbox address', async () => {
  const user = { id: 'u1', displayName: 'Ada', mail: null, userPrincipalName: 'ada@contoso.com' };
  const { native, requests } = fixture([
    Response.json(user),
    Response.json({ ...user, displayName: null, mail: 'ada.l@contoso.com' }),
  ]);
  expect(await native.identity(ctx)).toEqual({
    externalId: 'u1',
    name: 'Ada',
    handle: 'ada@contoso.com',
  });
  expect(await native.identity(ctx)).toMatchObject({ name: 'ada.l@contoso.com' });
  expect(requests[0]?.url).toBe(root + '/me?$select=id,displayName,mail,userPrincipalName');
});
