import { expect, it, vi } from 'vitest';
import type { ConnectionTransport } from '../../provider-net';
import { notionIdentity, probeNotion } from './notion';

const signal = new AbortController().signal;
const token = 'contract-only';
const workspace = 'ABCD0123-4567-89ab-cdef-0123456789ab';
const normalized = 'abcd0123456789abcdef0123456789ab';
const user = '34560123-4567-89ab-cdef-0123456789ab';
const page = { object: 'page', id: '1234567890abcdef1234567890abcdef' };
const current = { type: 'bot', bot: { workspace_id: workspace } };
function fixture(...values: unknown[]) {
  const send = vi.fn<ConnectionTransport['send']>(async (request, policy) => {
    expect(policy).toEqual({ kind: 'integration', origins: ['https://api.notion.com'] });
    expect(request.redirect).toBe('error');
    expect(request.headers.get('Authorization') === 'Bearer ' + token).toBe(true);
    expect(request.url).not.toContain(token);
    return Response.json(values.shift());
  });
  return { send };
}
it('L16 AC 29: compares the workspace rather than an empty name or the connected user', async () => {
  const identity = notionIdentity({
    workspace: { id: workspace, name: '' },
    user: { id: user, name: 'Member' },
  });
  expect(identity).toEqual({ externalId: normalized, name: 'Member', handle: 'Member' });
  const transport = fixture(current, { object: 'list', results: [page] }, page);
  expect(await probeNotion(transport, token, signal)).toEqual({
    externalId: identity?.externalId,
    scopes: ['read_content'],
    allowedOrigins: ['https://api.notion.com'],
  });
  expect(transport.send.mock.calls.map(([request]) => [request.method, request.url])).toEqual([
    ['GET', 'https://api.notion.com/v1/users/me'],
    ['POST', 'https://api.notion.com/v1/search'],
    ['GET', 'https://api.notion.com/v1/pages/' + page.id],
  ]);
});
it('L16 AC 29: never records an unprobed capability on an empty or inconsistent page search', async () => {
  const empty = fixture(current, { object: 'list', results: [] });
  expect((await probeNotion(empty, token, signal)).scopes).toEqual([]);
  const mismatch = fixture(current, { object: 'list', results: [page] }, { ...page, id: user });
  await expect(probeNotion(mismatch, token, signal)).rejects.toMatchObject({
    code: 'integrations.api_credential_invalid',
  });
  expect(notionIdentity({ workspace: { id: 'label' }, user: { id: user } })).toBeUndefined();
  await expect(probeNotion(fixture({ type: 'person' }), token, signal)).rejects.toMatchObject({
    code: 'integrations.api_credential_invalid',
  });
});
