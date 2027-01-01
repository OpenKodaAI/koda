import { expect, it } from 'vitest';
import { github, fixture } from './fixture';
it('L16 AC 27 posts Trello comments as JSON without placing text in a request URL', async () => {
  const { native, requests } = fixture([Response.json({ id: 'new' })]);
  const ctx = { ...github, integrationId: 'trello', fields: { apiKey: 'sample' } };
  expect(
    (await native.execute(ctx, 'comment', { issueId: 'card', text: 'draft comment' })).vendorItemId,
  ).toBe('new');
  expect(requests[0]?.url).toBe('https://api.trello.com/1/cards/card/actions/comments');
  expect(await requests[0]?.json()).toEqual({ text: 'draft comment' });
});
it('L16 AC 27 Drive verifies type before exporting a selected document', async () => {
  const { native, requests } = fixture([
    Response.json({ id: 'doc', name: 'File', mimeType: 'application/vnd.google-apps.document' }),
    new Response('export'),
  ]);
  expect(
    (await native.execute({ ...github, integrationId: 'google-drive' }, 'read_file', { id: 'doc' }))
      .data,
  ).toEqual({ text: 'export' });
  expect(requests[1]?.url).toContain('/doc/export?mimeType=text%2Fplain');
});
it('L16 AC 27 Dropbox paths cannot delete a parent directory', async () => {
  const { native, requests } = fixture([]);
  await expect(
    native.execute({ ...github, integrationId: 'dropbox' }, 'delete', { path: '/' }),
  ).rejects.toBeDefined();
  expect(requests).toHaveLength(0);
});
