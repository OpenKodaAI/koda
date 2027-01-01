import { createHash } from 'node:crypto';
import type { KodaClient } from '@koda/contracts/rpc';
import { expect } from 'vitest';

export async function upload(client: KodaClient, name: string, bytes: Buffer) {
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const {
    value: { uploadId },
  } = await client.uploads.begin({ name, size: bytes.length, sha256 });
  const {
    value: { received },
  } = await client.uploads.append({ uploadId, offset: 0, bytes: bytes.toString('base64') });
  expect(received).toBe(bytes.length);
  const { value: ref } = await client.uploads.commit({ uploadId, sha256 });
  expect(ref).toMatchObject({ uploadId, name, sizeBytes: received, blobId: 'blb_' + sha256 });
  return ref;
}
