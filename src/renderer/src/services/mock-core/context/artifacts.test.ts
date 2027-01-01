import { expect, it } from 'vitest';
import { createMockCore, fixtureId } from '..';
import { installCrypto } from './test-files';
installCrypto();
const agentId = fixtureId('agt', 'nova');
const fixture = () => createMockCore({ params: new URLSearchParams('live=off') });
const bytes = (s: string) => new TextEncoder().encode(s);
it('L14 AC 1: registers only agent output files, then reopens, downloads, and restores an exact HTML version', async () => {
  const core = fixture(),
    a = core.client.artifacts;
  const path = core.state.agent(agentId).storage.outputDir + '/report.html';
  await expect(a.track({ agentId, path: '/outside.html' })).rejects.toMatchObject({
    code: 'artifact.path_forbidden',
  });
  core.state.files.output(agentId, path, bytes('<h1>First</h1>'));
  const {
    value: { id },
  } = await a.track({ agentId, path });
  expect((await a.list({ agentId })).items).toHaveLength(1);
  expect((await a.content({ id, purpose: 'viewer' }))?.type).toBe('page');
  expect((await a.frameUrl({ id })).url).toMatch(/^koda-artifact:/);
  expect(
    (await core.client.frames.register({ kind: 'artifact', artifactVersionId: { id, version: 1 } }))
      .value.url,
  ).toMatch(/^koda-frame:/);
  await a.open({ id });
  await a.reveal({ id });
  core.state.files.output(agentId, path, bytes('<h1>Second</h1>'));
  expect((await a.rescan({ agentId })).value.changed).toBe(1);
  expect((await a.get({ id })).versions).toHaveLength(2);
  expect((await a.restoreVersion({ id, version: 1 })).value.currentVersion).toBe(3);
  const { value: file } = await a.download({ id });
  if (!('blobId' in file)) throw new Error('Expected browser download');
  expect(
    atob((await core.client.blobs.read({ blobId: file.blobId, offset: 0, length: 20 })).bytes),
  ).toBe('<h1>First</h1>');
  core.dispose();
});
it('refuses conflicting rename or restore and rolls back a partial selection', async () => {
  const core = fixture(),
    a = core.client.artifacts;
  const root = core.state.agent(agentId).storage.outputDir,
    path = root + '/notes.md';
  core.state.files.output(agentId, path, bytes('Useful'));
  const {
    value: { id },
  } = await a.track({ agentId, path });
  await expect(a.rename({ id, title: '../elsewhere.md' })).rejects.toMatchObject({
    code: 'artifact.name_invalid',
  });
  expect((await a.rename({ id, title: 'new.md' })).value.title).toBe('new.md');
  await expect(a.delete({ ids: [id, fixtureId('art', 'none')] })).rejects.toMatchObject({
    code: 'artifact.not_found',
  });
  expect(await a.content({ id, purpose: 'viewer' })).toEqual({
    type: 'markdown',
    markdown: 'Useful',
  });
  await a.delete({ ids: [id] });
  await a.restore({ ids: [id] });
  await a.delete({ ids: [id] });
  core.state.files.output(agentId, root + '/new.md', bytes('Other'));
  await expect(a.restore({ ids: [id] })).rejects.toMatchObject({
    code: 'artifact.restore_conflict',
  });
  core.dispose();
});
