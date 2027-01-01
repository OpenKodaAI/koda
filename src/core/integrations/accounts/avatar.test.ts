import { it, expect, vi } from 'vitest';
import { caller, f } from '../../../../test/fixtures/mcp-oauth/harness';
import { fixture, who, add } from './fixture';

const id = 'github';
const avatarUrl = 'https://avatars.githubusercontent.com/u/7';
const blobId = 'blb_' + 'a'.repeat(64);
it('L16 AC 3: use a single proxied avatar blob per identity and release its reference on removal', async () => {
  const { accounts, deps, identity } = fixture();
  const image = { ...who, avatarUrl: avatarUrl + '?private=fixture' };
  identity.mockResolvedValue(image);
  const fetchImage = vi.fn<typeof deps.media.fetchImage>(async () => ({
    status: 'ok',
    contentType: 'image/png',
    data: new Uint8Array(30),
  }));
  deps.media = { fetchImage };
  const removeRef = vi.fn();
  deps.blobs = {
    removeRef,
    async put(_bytes, owner, options) {
      expect(options?.maxBytes).toBe(256 * 1024);
      expect(owner.kind).toBe('avatar');
      f.t.db.write((tx) => {
        tx.conn
          .prepare("INSERT INTO blobs(id,size_bytes,mime,created_at) VALUES (?,30,'image/png',0)")
          .run(blobId);
        options?.bind?.(tx, blobId, 30);
      });
      return { id: blobId, sizeBytes: 30 };
    },
  };
  const accountId = await add(accounts);
  await vi.waitFor(() => expect(accounts.account(id, accountId).avatarBlobId).toBe(blobId));
  expect(JSON.stringify(accounts.view(id))).not.toContain(avatarUrl);
  expect(await add(accounts)).toBe(accountId);
  expect(fetchImage).toHaveBeenCalledOnce();
  expect(fetchImage).toHaveBeenCalledWith({ url: avatarUrl });
  await accounts.disconnectAccount({ id, accountId }, caller);
  expect(removeRef).toHaveBeenCalledWith(expect.anything(), blobId, {
    kind: 'avatar',
    id: accountId,
  });
});
it('L16 AC 3: an oversized avatar does not block account adoption or produce a blob reference', async () => {
  const { accounts, deps, identity } = fixture();
  const image = { ...who, avatarUrl };
  identity.mockResolvedValue(image);
  deps.media = {
    fetchImage: async () => ({
      status: 'ok',
      contentType: 'image/png',
      data: new Uint8Array(256 * 1024 + 1),
    }),
  };
  const accountId = await add(accounts);
  await accounts.close();
  expect(accounts.account(id, accountId).avatarBlobId).toBeUndefined();
  expect(deps.blobs.put).not.toHaveBeenCalled();
});
it('L16 AC 23: foreign avatar origins and raw SVG cannot reach the blob store', async () => {
  const { accounts, deps, identity } = fixture();
  const foreign = { ...who, avatarUrl: 'https://foreign.test/user.png' };
  identity.mockResolvedValueOnce(foreign);
  const fetchImage = vi.fn<typeof deps.media.fetchImage>(async () => ({
    status: 'ok',
    contentType: 'image/svg+xml',
    data: new Uint8Array(30),
  }));
  deps.media = { fetchImage };
  const accountId = await add(accounts);
  expect(fetchImage).not.toHaveBeenCalled();
  const original = { ...who, avatarUrl };
  identity.mockResolvedValueOnce(original);
  expect(await add(accounts)).toBe(accountId);
  expect(fetchImage).toHaveBeenCalledOnce();
  expect(deps.blobs.put).not.toHaveBeenCalled();
});
