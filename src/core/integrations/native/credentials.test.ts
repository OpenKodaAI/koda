import { it, expect } from 'vitest';
import { fixture, github } from './fixture';
const pat = {
  ...github,
  integrationId: 'gitlab',
  configuredOrigin: 'https://forge.example',
  methodIndex: 2,
};
const user = { id: 7, username: 'person' };
const token = {
  user_id: 7,
  active: true,
  revoked: false,
  scopes: ['read_api', 'read_user'],
  token: github.token,
};
it('L16 AC 29: reports only the self token permissions of the verified GitLab user', async () => {
  const { native, requests } = fixture([Response.json(user), Response.json(token)]);
  expect(await native.probeApi(pat)).toEqual({
    externalId: '7',
    name: 'person',
    handle: 'person',
    scopes: token.scopes,
  });
  expect(requests[1]).toMatchObject({
    url: 'https://forge.example/api/v4/personal_access_tokens/self',
    method: 'GET',
  });
  expect(requests[1]?.headers.get('private-token')).toBe(github.token);
});
it.each([
  { ...token, user_id: 8 },
  { ...token, revoked: true },
  { ...token, active: false },
])('L16 AC 29: rejects mismatched or inactive GitLab tokens %#', async (data) => {
  const { native } = fixture([Response.json(user), Response.json(data)]);
  await expect(native.probeApi(pat)).rejects.toMatchObject({
    code: 'integrations.api_credential_invalid',
  });
});
it('L16 AC 29: a CLI login cannot substitute for a separate API credential', async () => {
  const { native, requests } = fixture([], { cliToken: async () => github.token });
  await expect(native.probeApi({ ...github, methodIndex: 0 })).rejects.toMatchObject({
    code: 'integrations.method_unavailable',
  });
  expect(requests).toHaveLength(0);
});
it('L16 AC 27: rejects an unregistered Trello app instead of falling back to a supplied key', async () => {
  const { native, requests } = fixture([
    Response.json({ id: '1', username: 'user', fullName: 'Name' }),
  ]);
  await expect(
    native.identity({
      ...github,
      methodIndex: 0,
      integrationId: 'trello',
      fields: { apiKey: 'fixture' },
    }),
  ).rejects.toMatchObject({ code: 'integrations.method_unavailable' });
  expect(requests).toHaveLength(0);
});
it('L16 AC 27: Intercom does not let a tool argument select the note author', async () => {
  const { native, requests } = fixture([
    Response.json({ id: '1', name: 'A' }),
    Response.json({ id: '3' }),
  ]);
  const ctx = { ...github, integrationId: 'intercom', region: 'au' };
  const note = { conversation_id: '3', body: 'Note' };
  await expect(native.execute(ctx, 'add_note', { ...note, admin: 'other' })).rejects.toMatchObject({
    code: 'tool.invalid_input',
  });
  await native.execute(ctx, 'add_note', note);
  expect(requests[0]?.url).toBe('https://api.au.intercom.io/me');
  expect(requests[1]?.headers.get('Intercom-Version')).toBe('2.17');
  expect(await requests[1]?.json()).toEqual({
    admin_id: '1',
    message_type: 'note',
    type: 'admin',
    body: 'Note',
  });
});
it('L16 AC 37: GitLab token expiry uses midnight UTC and never expands missing permissions', async () => {
  const { native } = fixture([
    Response.json(user),
    Response.json({ ...token, scopes: undefined, expires_at: '2027-02-01' }),
  ]);
  expect(await native.identity(pat)).toMatchObject({ expiresAt: Date.UTC(2027, 1, 1), scopes: [] });
});
it('L16 AC 37: GitHub reports a validated UTC expiry header, never a vendor date from the body', async () => {
  const response = { login: 'login', id: 12, expires_at: '2027-02-02' };
  const { native } = fixture([
    Response.json(response, {
      headers: { 'GitHub-Authentication-Token-Expiration': '2027-02-01 11:12:13 UTC' },
    }),
    Response.json(response, {
      headers: { 'GitHub-Authentication-Token-Expiration': '2027-02-30 11:12:13 UTC' },
    }),
  ]);
  expect(await native.identity({ ...github, methodIndex: 2 })).toMatchObject({
    expiresAt: Date.UTC(2027, 1, 1, 11, 12, 13),
  });
  expect(await native.identity({ ...github, methodIndex: 2 })).not.toHaveProperty('expiresAt');
});
it('L16 AC 37: missing or invalid expiry metadata does not revoke a valid account', async () => {
  const { native } = fixture([
    Response.json(user),
    Response.json({ ...token, expires_at: 'not-a-date' }),
    Response.json(user),
    new Response(null, { status: 403 }),
  ]);
  expect(await native.identity(pat)).not.toHaveProperty('expiresAt');
  expect(await native.identity(pat)).toEqual({
    externalId: '7',
    name: 'person',
    handle: 'person',
    scopes: [],
  });
});
