import { it, expect } from 'vitest';
import { fixture, github } from './fixture';
const sha = 'e'.repeat(40);
it('L16 AC 27 rejects GitHub approval of a superseded head', async () => {
  const { native, requests } = fixture([
    Response.json({ id: 1, login: 'actor' }),
    Response.json({ number: 3, user: { id: 2 }, head: { sha: 'a'.repeat(40) } }),
  ]);
  await expect(
    native.execute(github, 'review_pull_request', {
      owner: 'u',
      repo: 'r',
      pull_number: 3,
      event: 'APPROVE',
      body: 'ok',
      commit_id: sha,
    }),
  ).rejects.toMatchObject({ code: 'forge.head_changed' });
  expect(requests.map((r) => r.method)).toEqual(['GET', 'GET']);
});
it('L16 AC 27 refuses GitLab self approval', async () => {
  const { native, requests } = fixture([
    Response.json({ id: 6, repository_object_format: 'sha1' }),
    Response.json({ id: 1, username: 'actor' }),
    Response.json({ iid: 3, author: { id: 1 }, sha }),
  ]);
  await expect(
    native.execute({ ...github, integrationId: 'gitlab' }, 'review_merge_request', {
      project: 6,
      iid: 3,
      action: 'approve',
      sha,
    }),
  ).rejects.toMatchObject({ code: 'forge.cannot_review_own' });
  expect(requests.map((r) => r.method)).toEqual(['GET', 'GET', 'GET']);
});
