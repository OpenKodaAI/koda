import { it, expect } from 'vitest';
import { join } from 'node:path';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { writeZip } from '../../storage';
import { fixture, github } from './fixture';
const drive = { ...github, integrationId: 'google-drive' };
const dropbox = { ...github, integrationId: 'dropbox' };
const signal = new AbortController().signal;
const doc = {
  id: 'doc',
  mimeType: 'application/vnd.google-apps.document',
  name: 'Notes',
  parents: ['work'],
};
const folder = { externalId: 'work', name: 'Project' };
const file = {
  '.tag': 'file',
  id: 'id:a',
  path_lower: '/project/new.txt',
  name: 'new.txt',
  size: 4,
};
it('L13 AC 24 and L16 AC 27: Drive snapshots list scoped pages before using deltas', async () => {
  const { native, requests } = fixture([
    Response.json({ startPageToken: 'start' }),
    Response.json({ files: [], nextPageToken: 'page' }),
    Response.json({ files: [doc] }),
    Response.json({ changes: [], nextPageToken: 'next' }),
    Response.json({ changes: [], newStartPageToken: 'end' }),
    Response.json({ startPageToken: 'fresh' }),
    Response.json({ files: [] }),
  ]);
  const first = await native.changes(drive, [folder], undefined, signal);
  expect(first.files).toEqual([{ externalId: 'doc', name: 'Notes', mime: doc.mimeType }]);
  expect(first.removed).toBeUndefined();
  expect(requests[0]?.url).toBe('https://www.googleapis.com/drive/v3/changes/startPageToken');
  const listing = new URL(requests[2]!.url);
  expect(listing.searchParams.get('q')).toContain("'work' in parents");
  expect(listing.searchParams.get('pageToken')).toBe('page');
  expect(listing.searchParams.get('fields')).toContain('incompleteSearch');
  const second = await native.changes(drive, [folder], first.cursor, signal);
  expect(second).toMatchObject({ files: [], removed: [] });
  expect(second.cursor).not.toBe(first.cursor);
  expect(new URL(requests[3]!.url).searchParams.get('pageToken')).toBe('start');
  const next = await native.changes(
    drive,
    [{ ...folder, externalId: 'other' }],
    second.cursor,
    signal,
  );
  expect(next.files).toEqual([]);
  expect(next.removed).toBeUndefined();
  expect(requests[5]?.url).toBe(requests[0]?.url);
});
it('L13 AC 24: export HTML from a real bounded Drive ZIP and download binary data as media', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'native-doc-'));
  try {
    const file = join(dir, 'doc.zip');
    await writeZip(file, [{ name: 'doc.html', bytes: Buffer.from('<p>test</p>') }]);
    const { native, requests } = fixture([
      new Response(new Uint8Array(await readFile(file))),
      new Response('file'),
    ]);
    const result = await native.readFile(drive, 'doc', 'text/html', signal);
    expect(Buffer.from(result.bytes).toString()).toBe('<p>test</p>');
    expect(requests[0]?.url).toBe(
      'https://www.googleapis.com/drive/v3/files/doc/export?mimeType=application%2Fzip',
    );
    await native.readFile(drive, 'pdf', 'application/pdf', signal);
    expect(requests[1]?.url).toBe('https://www.googleapis.com/drive/v3/files/pdf?alt=media');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
it('L16 AC 27: refuses incomplete pages, mismatched accounts and oversized downloads', async () => {
  const { native, requests } = fixture([
    Response.json({ files: [], incompleteSearch: true }),
    new Response(new Uint8Array(25 * 1024 * 1024 + 1)),
  ]);
  await expect(
    native.browse(drive, { brand: 'google-drive', accountId: 'acc_other' }),
  ).rejects.toMatchObject({ code: 'integrations.account_mismatch' });
  await expect(
    native.browse(drive, { brand: 'google-drive', accountId: 'acc_account' }),
  ).rejects.toMatchObject({ code: 'knowledge.source_unavailable' });
  await expect(native.readFile(dropbox, 'id:xyz', 'application/pdf', signal)).rejects.toMatchObject(
    { code: 'net.too_large' },
  );
  expect(requests).toHaveLength(2);
});
it('L16 AC 27: Dropbox obtains a fresh recursive selection, honors continuation and downloads by ID', async () => {
  const { native, requests, policies } = fixture([
    Response.json({ entries: [file], has_more: true, cursor: 'one' }),
    Response.json({ entries: [], has_more: false, cursor: 'two' }),
    Response.json({ entries: [], has_more: false, cursor: 'three' }),
    new Response('text'),
  ]);
  const picked = [{ externalId: 'id:folder', name: 'Project' }];
  const initial = await native.changes(dropbox, picked, undefined, signal);
  expect(initial.files).toEqual([{ externalId: 'id:a', name: 'new.txt', mime: 'text/plain' }]);
  expect(initial.removed).toBeUndefined();
  expect(requests[0]?.url).toBe('https://api.dropboxapi.com/2/files/list_folder');
  expect(await requests[0]?.json()).toEqual({
    path: 'id:folder',
    recursive: true,
    include_deleted: false,
  });
  expect(await requests[1]?.json()).toEqual({ cursor: 'one' });
  const next = await native.changes(dropbox, picked, initial.cursor, signal);
  expect(next).toMatchObject({ files: [], removed: [] });
  expect(requests[2]?.url).toBe('https://api.dropboxapi.com/2/files/list_folder/continue');
  expect(await requests[2]?.json()).toEqual({ cursor: 'two' });
  expect(next.cursor).not.toBe(initial.cursor);
  await native.readFile(dropbox, 'id:a', 'text/plain', signal);
  expect(requests[3]).toMatchObject({
    url: 'https://content.dropboxapi.com/2/files/download',
    method: 'POST',
  });
  expect(requests[3]?.headers.get('Dropbox-API-Arg')).toBe('{"path":"id:a"}');
  expect(policies[3]).toEqual({ kind: 'integration', origins: ['https://content.dropboxapi.com'] });
});

it('L13 AC 24: rechecks Drive selection after moves and refuses cyclic pagination', async () => {
  const { native, requests } = fixture([
    Response.json({ startPageToken: 'initial' }),
    Response.json({ files: [doc] }),
    Response.json({ changes: [{ fileId: 'doc' }], newStartPageToken: 'after' }),
    Response.json({ files: [] }),
    Response.json({ files: [], nextPageToken: 'stuck' }),
    Response.json({ files: [], nextPageToken: 'stuck' }),
  ]);
  const first = await native.changes(drive, [folder], undefined, signal);
  const next = await native.changes(drive, [folder], first.cursor, signal);
  expect(next.files).toEqual([]);
  expect(next.removed).toBeUndefined();
  expect(requests[3]?.url).toBe(requests[1]?.url);
  await expect(
    native.browse(drive, { brand: 'google-drive', accountId: 'acc_account' }),
  ).rejects.toMatchObject({ code: 'knowledge.source_unavailable' });
});
it('L16 AC 27: a path-only Dropbox deletion forces complete scoped reconciliation', async () => {
  const { native, requests } = fixture([
    Response.json({ entries: [file], has_more: false, cursor: 'before' }),
    Response.json({
      entries: [{ '.tag': 'deleted', path_lower: '/project/new.txt' }],
      has_more: false,
      cursor: 'after',
    }),
    Response.json({ entries: [], has_more: false, cursor: 'fresh' }),
  ]);
  const picked = [{ externalId: 'id:folder', name: 'Project' }];
  const first = await native.changes(dropbox, picked, undefined, signal);
  const next = await native.changes(dropbox, picked, first.cursor, signal);
  expect(next.removed).toBeUndefined();
  expect(next.files).toEqual([]);
  expect(requests[2]?.url).toBe(requests[0]?.url);
});
it('L16 AC 27: Drive CSV, plain-text exports and ordinary media use separate requests', async () => {
  const { native, requests } = fixture([
    new Response('csv'),
    new Response('slide'),
    new Response('notes'),
  ]);
  await native.readFile(drive, 'sheets', 'text/csv', signal);
  await native.readFile(drive, 'slides', 'text/plain', signal);
  await native.readFile(drive, 'media:notes', 'text/plain', signal);
  expect(requests.map((r) => r.url)).toEqual([
    'https://www.googleapis.com/drive/v3/files/sheets/export?mimeType=text%2Fcsv',
    'https://www.googleapis.com/drive/v3/files/slides/export?mimeType=text%2Fplain',
    'https://www.googleapis.com/drive/v3/files/notes?alt=media',
  ]);
});

it('L16 AC 27: a Dropbox 409 cursor reset enumerates a fresh selection', async () => {
  const { native, requests } = fixture([
    Response.json({ entries: [file], has_more: false, cursor: 'before' }),
    Response.json({ error: { '.tag': 'reset' } }, { status: 409 }),
    Response.json({ entries: [], has_more: false, cursor: 'fresh' }),
  ]);
  const picked = [{ externalId: 'id:folder', name: 'Project' }];
  const first = await native.changes(dropbox, picked, undefined, signal);
  const next = await native.changes(dropbox, picked, first.cursor, signal);
  expect(next.removed).toBeUndefined();
  expect(next.files).toEqual([]);
  expect(requests[2]?.url).toBe(requests[0]?.url);
});

it('L16 AC 27: explicit picked files fetch metadata by ID and use the source type for plain text', async () => {
  const { native, requests } = fixture([
    Response.json({ startPageToken: 'initial' }),
    Response.json({ id: 'a', name: 'a.txt', mimeType: 'text/plain' }),
    Response.json(file),
  ]);
  const first = await native.changes(
    drive,
    [{ name: 'a.txt', externalId: 'file:a' }],
    undefined,
    signal,
  );
  expect(first.files).toEqual([{ externalId: 'media:a', name: 'a.txt', mime: 'text/plain' }]);
  expect(requests[1]?.url).toContain('https://www.googleapis.com/drive/v3/files/a?fields=');
  const second = await native.changes(
    dropbox,
    [{ name: 'new.txt', externalId: 'file:id:a' }],
    undefined,
    signal,
  );
  expect(second.files[0]?.externalId).toBe('id:a');
  expect(requests[2]?.url).toBe('https://api.dropboxapi.com/2/files/get_metadata');
  expect(await requests[2]?.json()).toEqual({ path: 'id:a' });
});
it('L16 AC 27: reflected credentials never leave the binary download port', async () => {
  const { native } = fixture([new Response('prefix' + github.token + 'suffix')]);
  await expect(native.readFile(dropbox, 'id:a', 'text/plain', signal)).rejects.toMatchObject({
    code: 'integrations.api_credential_invalid',
  });
});
