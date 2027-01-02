import { createIntegrationCatalogue } from '../catalogue';
import { it, expect } from 'vitest';
import { fixture, github } from './fixture';

const vendorCases = [
  {
    id: 'trello',
    path: 'https://api.trello.com/1/members/me',
    profile: { id: 'uid', fullName: 'Member', username: 'member' },
    revoke: 'https://api.trello.com/1/tokens/synthetic-token',
    verb: 'DELETE',
  },
  {
    id: 'dropbox',
    path: 'https://api.dropboxapi.com/2/users/get_current_account',
    profile: { account_id: 'uid', name: { display_name: 'Member' }, email: 'a@example.invalid' },
    revoke: 'https://api.dropboxapi.com/2/auth/token/revoke',
    verb: 'POST',
  },
  {
    id: 'google-drive',
    path: 'https://www.googleapis.com/drive/v3/about?fields=user(permissionId,displayName,emailAddress)',
    profile: {
      user: { permissionId: 'uid', displayName: 'Member', emailAddress: 'a@example.invalid' },
    },
    revoke: 'https://oauth2.googleapis.com/revoke',
    verb: 'POST',
  },
];
for (const { id, path, profile, revoke, verb } of vendorCases) {
  // The browser sign-in of Trello goes to its MCP server, never to the API.
  it.each(id === 'trello' ? [1] : [0, 1])(
    'L16 AC 27 and AC 12: ' + id + ' method %i validates identity, refuses redirects and revokes',
    async (methodIndex) => {
      const ctx = {
        ...github,
        integrationId: id,
        methodIndex,
        fields: id === 'trello' ? { apiKey: 'fixture-key' } : undefined,
      };
      const bundled = createIntegrationCatalogue();
      const catalogue = {
        get(id: string) {
          const row = bundled.get(id);
          const first = row.auth[0];
          if (first?.type === 'oauth-pkce') first.clientId = 'fixture-key';
          return row;
        },
      };
      const { native, requests, policies } = fixture(
        [
          Response.json(profile),
          Response.redirect('https://example.invalid'),
          new Response(null, { status: 200 }),
        ],
        { catalogue },
      );
      expect(await native.identity(ctx)).toMatchObject({ externalId: 'uid', name: 'Member' });
      expect(requests[0]).toMatchObject({ url: path, method: id === 'dropbox' ? 'POST' : 'GET' });
      expect(requests[0]?.headers.get('authorization')).toBe(
        id === 'trello'
          ? 'OAuth oauth_consumer_key="fixture-key", oauth_token="synthetic-token"'
          : 'Bearer synthetic-token',
      );
      await expect(native.test(ctx)).rejects.toMatchObject({
        code: 'integrations.host_not_allowed',
      });
      expect(await native.revoke(ctx)).toBe('revoked');
      expect(requests[2]).toMatchObject({ url: revoke, method: verb });
      expect(policies[2]).toMatchObject({ origins: [new URL(revoke).origin] });
      if (id === 'google-drive') {
        expect(requests[2]?.headers.has('authorization')).toBe(false);
        expect(await requests[2]?.text()).toBe('token=synthetic-token');
      }
    },
  );
}
it('L16 AC 27: Trello board names and card creations use separate read/write classes', async () => {
  const ctx = {
    ...github,
    ...{ integrationId: 'trello', methodIndex: 1, fields: { apiKey: 'fixture-key' } },
  };
  const { native, requests } = fixture([
    Response.json([{ id: 'a', name: 'project', secret: github.token }]),
    Response.json({ id: 'new', name: 'Example', raw: 'drop' }),
  ]);
  expect(await native.execute(ctx, 'list_boards', {})).toEqual({
    data: [{ id: 'a', name: 'project' }],
  });
  expect(requests[0]?.url).toBe('https://api.trello.com/1/members/me/boards');
  expect(native.definitions('trello').find((t) => t.name === 'create_card')?.classes).toEqual([
    'write',
  ]);
  expect(await native.execute(ctx, 'create_card', { idList: 'abc', name: 'Example' })).toEqual({
    data: { id: 'new', name: 'Example' },
    vendorItemId: 'new',
  });
  expect(requests[1]).toMatchObject({
    method: 'POST',
    url: 'https://api.trello.com/1/cards?idList=abc&name=Example',
  });
});
it('L16 AC 27: Dropbox and Drive trim listings and upload only bounded files', async () => {
  const drive = { ...github, integrationId: 'google-drive' };
  const dropbox = { ...github, integrationId: 'dropbox' };
  const { native, requests } = fixture([
    Response.json({ entries: [], has_more: false, cursor: 'private' }),
    Response.json({ id: 'id:f', name: 'a.txt' }),
    Response.json({ files: [] }),
    Response.json({ id: 'f' }),
  ]);
  expect(await native.execute(dropbox, 'list_folder', {})).toEqual({ data: [] });
  expect(await native.execute(dropbox, 'upload', { path: '/a.txt', text: 'hello' })).toEqual({
    data: { id: 'id:f', name: 'a.txt' },
    vendorItemId: 'id:f',
  });
  expect(requests[1]?.url).toBe('https://content.dropboxapi.com/2/files/upload');
  expect(await requests[1]?.text()).toBe('hello');
  expect(await native.execute(drive, 'list_folder', {})).toEqual({ data: [] });
  expect(await native.execute(drive, 'upload_file', { name: 'a.txt', text: 'hello' })).toEqual({
    data: { id: 'f' },
    vendorItemId: 'f',
  });
  expect(requests[3]?.url).toBe(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart',
  );
  expect(await requests[3]?.text()).toContain('hello');
  expect(native.definitions('google-drive').find((t) => t.name === 'upload_file')?.classes).toEqual(
    ['write'],
  );
  expect(native.definitions('dropbox').find((t) => t.name === 'upload')?.classes).toEqual([
    'write',
  ]);
});
