import { expect, it } from 'vitest';
import { createMockCore, fixtureId } from '..';
import { fileUpload, installCrypto } from './test-files';
installCrypto();
const agentId = fixtureId('agt', 'nova');
const fixture = () => createMockCore({ params: new URLSearchParams('live=off') });

it('L13 AC 28: claims only new files after validating the full batch and scopes each chunk', async () => {
  const core = fixture(),
    k = core.client.knowledge;
  const first = await fileUpload(core, 'notes.md', '# Foo\nSmall file');
  await expect(
    k.addFiles({ agentId, uploads: [first, { ...first, uploadId: 'other' }] }),
  ).rejects.toMatchObject({ code: 'upload.not_found' });
  expect(await k.list({ agentId })).toEqual([]);
  const {
    value: { items },
  } = await k.addFiles({ agentId, uploads: [first] });
  const id = items[0]!.id;
  expect((await k.chunk({ itemId: id, chunk: 1 })).text).toContain('Small file');
  const second = await fileUpload(core, 'dup.md', '# Foo\nSmall file');
  const third = await fileUpload(core, 'new.md', 'Next');
  const batch = await k.addFiles({ agentId, uploads: [second, third] });
  expect(batch.value.skipped).toEqual([
    { uploadId: second.uploadId, existingId: id, code: 'knowledge.duplicate' },
  ]);
  expect(batch.value.items).toHaveLength(1);
  await expect(k.chunk({ itemId: batch.value.items[0]!.id, chunk: 1 })).rejects.toMatchObject({
    code: 'knowledge.not_found',
  });
  await expect(k.retry({ id })).rejects.toMatchObject({ code: 'knowledge.not_failed' });
  await expect(k.resume({ id, confirmEstimate: true })).rejects.toMatchObject({
    code: 'knowledge.not_paused',
  });
  await k.setUntrusted({ id, untrusted: true });
  await k.setMediaReading({ id, readImages: 'local' });
  await k.setHostCopy({ id, enabled: true });
  expect(await k.get({ id })).toMatchObject({
    status: 'indexed',
    untrusted: true,
    hostCopy: true,
    readImages: 'local',
  });
  expect((await k.docs({ id })).items).toHaveLength(1);
  await core.client.uploads.cancel({ uploadId: second.uploadId });
  await k.remove({ ids: [id] });
  await expect(
    core.client.blobs.read({ blobId: first.blobId, offset: 0, length: 3 }),
  ).rejects.toMatchObject({ code: 'blob.not_found' });
  core.dispose();
});

it('L13 AC 16: shows disconnected sources and refuses invalid addresses without requesting a network', async () => {
  const core = fixture(),
    k = core.client.knowledge;
  expect(await k.sources({})).toHaveLength(9);
  await expect(
    k.sourceBrowse({ brand: 'google-drive', accountId: fixtureId('acc', 'drive') }),
  ).rejects.toMatchObject({ code: 'knowledge.source_unavailable' });
  await expect(k.addLink({ agentId, url: 'file:///report' })).rejects.toMatchObject({
    code: 'knowledge.invalid_url',
  });
  await expect(
    k.addRepo({ agentId, source: { url: 'http://example.test/repo' } }),
  ).rejects.toMatchObject({ code: 'knowledge.repo_scheme' });
  core.state.files.offer({
    name: 'notes',
    files: [{ name: 'readme.md', bytes: new TextEncoder().encode('Hello') }],
  });
  const grant = (await core.client.app.pickGrants({ kind: 'directory' })).value.grants[0]!;
  const {
    value: { id },
  } = await k.addFolder({ agentId, grant });
  expect((await k.docs({ id })).items[0]).toMatchObject({ title: 'readme.md', status: 'indexed' });
  expect((await k.syncNow({ id })).value.status).toBe('indexed');
  await expect(
    k.updateSelection({ id, selection: [{ name: 'one', externalId: 'doc' }] }),
  ).rejects.toMatchObject({ code: 'integrations.not_connected' });
  core.dispose();
});

it('L13: rejects missing and superseded estimates and keeps the current request available', async () => {
  const core = fixture(),
    k = core.client.knowledge;
  const {
    value: { id },
  } = await k.addLink({ agentId, url: 'https://example.test/scan.pdf' });
  const item = core.state.knowledge.get(id).item;
  item.status = 'indexing';
  item.paused = { reason: 'budget', tokens: 0, costMicro: null };
  await expect(k.resume({ id, confirmEstimate: true })).rejects.toMatchObject({
    code: 'knowledge.not_paused',
  });
  const estimateId = 'a'.repeat(64);
  item.paused = { purpose: 'ocr', reason: 'confirm', tokens: 0, costMicro: 10000, estimateId };
  await expect(k.resume({ id, confirmEstimate: true })).rejects.toMatchObject({
    code: 'knowledge.not_paused',
  });
  await expect(
    k.resume({ id, confirmEstimate: true, estimateId: 'b'.repeat(64) }),
  ).rejects.toMatchObject({ code: 'knowledge.not_paused' });
  expect((await k.get({ id })).paused?.estimateId).toBe(estimateId);
  await k.setMediaReading({ id, transcribeMedia: false });
  expect((await k.get({ id })).paused?.estimateId).toBe(estimateId);
  await k.resume({ id, confirmEstimate: true, estimateId });
  expect((await k.get({ id })).paused).toBeUndefined();
  await expect(k.resume({ id, confirmEstimate: true, estimateId })).rejects.toMatchObject({
    code: 'knowledge.not_paused',
  });
});

it('L10 §5.3: copied knowledge owns a separate item, docs, chunks and upload reference', async () => {
  const core = fixture();
  try {
    const { knowledge: k, agents, blobs } = core.client;
    const file = await fileUpload(core, 'map.md', '# Ports\nThe northern port');
    const [source] = (await k.addFiles({ agentId, uploads: [file] })).value.items;
    const id = source!.id;
    await k.setHostCopy({ id, enabled: true });
    await k.setUntrusted({ id, untrusted: true });
    const { value: agent } = await agents.duplicate({ id: agentId });
    const items = await k.list({ agentId: agent.id });
    expect(items).toHaveLength(1);
    const copy = items[0]!;
    expect(copy).toMatchObject({
      agentId: agent.id,
      name: 'map.md',
      untrusted: true,
      hostCopy: false,
      status: 'indexed',
    });
    expect(copy.id).not.toBe(id);
    expect((await k.docs({ id: copy.id })).items).toEqual((await k.docs({ id })).items);
    const firstChunk = (itemId: string) => [...core.state.knowledge.get(itemId).chunks.keys()][0]!;
    const chunk = firstChunk(copy.id);
    expect(chunk).not.toBe(firstChunk(id));
    await expect(k.chunk({ itemId: id, chunk })).rejects.toMatchObject({
      code: 'knowledge.not_found',
    });
    await k.setUntrusted({ id: copy.id, untrusted: false });
    expect((await k.get({ id })).untrusted).toBe(true);
    await k.remove({ ids: [id] });
    expect((await k.chunk({ itemId: copy.id, chunk })).text).toContain('The northern port');
    const read = () => blobs.read({ blobId: file.blobId, offset: 0, length: 4 });
    await expect(read()).resolves.toBeDefined();
    await agents.delete({ id: agent.id, confirmName: agent.name });
    await expect(k.get({ id: copy.id })).rejects.toMatchObject({ code: 'knowledge.not_found' });
    await expect(read()).rejects.toMatchObject({ code: 'blob.not_found' });
  } finally {
    core.dispose();
  }
});

it('L13 §5.3: an interrupted mock copy keeps the prior documents and requires its own retry', async () => {
  const core = fixture();
  try {
    const { knowledge: k, agents } = core.client;
    const url = 'https://example.test/sync';
    const previous = [{ name: 'note.md', bytes: new TextEncoder().encode('Prior route') }];
    core.state.knowledge.addresses.set(url, previous);
    const {
      value: { id },
    } = await k.addLink({ agentId, url });
    const item = core.state.knowledge.get(id).item;
    item.status = 'indexing';
    item.paused = { reason: 'confirm', tokens: 0, costMicro: null, estimateId: 'a'.repeat(64) };
    item.warnings = [{ key: 'agents.indexing.mediaInterrupted' }];
    const { value: copy } = await agents.duplicate({ id: agentId });
    const items = await k.list({ agentId: copy.id });
    expect(items).toHaveLength(1);
    const copyId = items[0]!.id;
    const details = await k.get({ id: copyId });
    expect(details).toMatchObject({
      lastSyncedAt: item.lastSyncedAt,
      nextSyncAt: null,
      warnings: item.warnings,
    });
    expect(details.paused?.estimateId).toMatch(/^[a-f0-9]{64}$/);
    expect(details.paused?.estimateId).not.toBe(item.paused.estimateId);
    expect(details.docs.items).toHaveLength(1);
    await expect(
      k.resume({ id: copyId, confirmEstimate: true, estimateId: item.paused.estimateId }),
    ).rejects.toMatchObject({ code: 'knowledge.not_paused' });
    await k.resume({ id: copyId, confirmEstimate: true, estimateId: details.paused?.estimateId });
    const next = await k.get({ id: copyId });
    expect(next).toMatchObject({ status: 'indexed', warnings: [], nextSyncAt: expect.any(String) });
    expect(next.paused).toBeUndefined();
    expect((await k.get({ id })).paused).toEqual(item.paused);
  } finally {
    core.dispose();
  }
});
