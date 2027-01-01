import type { UploadRef } from '@koda/contracts/entities/uploads';
import { fail, type MockKernel } from '../kernel';

export type MockFile = { name: string; bytes: Uint8Array };
export type Selection = MockFile | { name: string; files: MockFile[] };
export interface StoredFile extends MockFile {
  mime: string;
  blobId: string;
  owners: Set<string>;
}
const HOUR = 3_600_000;
export const CHUNK = 1_048_576;

interface Transfer {
  readonly id: UploadRef['uploadId'];
  name: string;
  size: number;
  sha256?: string;
  waveform?: number[];
  parts: Uint8Array[];
  received: number;
  expires: number;
  ref?: UploadRef;
}

export class MockFiles {
  readonly recordingDurations = new Map<string, number>();
  private readonly offered: Selection[] = [];
  private readonly grants = new Map<
    string,
    { clientId: string; expires: number; selection: Selection }
  >();
  readonly outputs = new Map<string, Map<string, Uint8Array>>();
  output(agentId: string, path: string, bytes: Uint8Array) {
    const entries = this.outputs.get(agentId) ?? new Map<string, Uint8Array>();
    entries.set(path, bytes.slice());
    this.outputs.set(agentId, entries);
  }
  readonly blobs = new Map<string, StoredFile>();
  private readonly pending = new Map<string, Transfer>();
  constructor(private readonly kernel: MockKernel) {}

  offer(...items: Selection[]) {
    this.offered.push(...structuredClone(items));
  }
  pick(clientId: string, kind: 'file' | 'directory', multiple = false) {
    const grants: string[] = [];
    while (grants.length < (multiple ? 200 : 1)) {
      const index = this.offered.findIndex((row) => 'files' in row === (kind === 'directory'));
      if (index < 0) break;
      const selection = this.offered.splice(index, 1)[0];
      if (!selection) break;
      const grant = this.kernel.newId('grant').slice(-22);
      this.grants.set(grant, { clientId, expires: this.kernel.now() + 600_000, selection });
      grants.push(grant);
    }
    return grants;
  }
  take(token: string, clientId: string): Selection {
    const row = this.grants.get(token);
    if (!row || row.clientId !== clientId || row.expires <= this.kernel.now())
      fail('path.grant_invalid');
    this.grants.delete(token);
    return row.selection;
  }
  private expire() {
    const now = this.kernel.now();
    for (const [id, row] of this.pending) if (row.expires <= now) this.cancel(id);
  }
  begin(name: string, size: number, sha256?: string, waveform?: number[]) {
    this.expire();
    if (size > 100_000_000) fail('upload.too_large');
    if (!name.trim() || /[/\\\p{Cc}]/u.test(name) || !Number.isSafeInteger(size) || size < 0)
      fail('rpc.invalid_input');
    if (this.pending.size >= 20) fail('upload.quota');
    const id = this.kernel.newId('upl');
    this.pending.set(id, {
      id,
      name,
      size,
      sha256,
      waveform,
      received: 0,
      parts: [],
      expires: this.kernel.now() + HOUR,
    });
    return id;
  }
  transfer(id: string) {
    const item = this.pending.get(id);
    if (!item) fail('upload.not_found');
    if (item.expires <= this.kernel.now()) {
      this.cancel(id);
      fail('upload.expired');
    }
    return item;
  }
  receipt(id: string) {
    const ref = this.transfer(id).ref;
    if (!ref) fail('upload.not_found');
    return ref;
  }
  append(id: string, offset: number, bytes: Uint8Array) {
    const row = this.transfer(id);
    if (row.ref) fail('upload.expired');
    if (row.received !== offset) fail('upload.offset_mismatch');
    if (!bytes.length) fail('rpc.invalid_input');
    if (bytes.length > CHUNK || offset + bytes.length > row.size) fail('upload.too_large');
    row.parts.push(bytes);
    row.received += bytes.length;
    row.expires = this.kernel.now() + HOUR;
    return row.received;
  }
  complete(id: string, ref: UploadRef, bytes: Uint8Array) {
    const row = this.transfer(id);
    if (row.ref) fail('upload.expired');
    this.store({ ...ref, bytes }, id);
    row.ref = ref;
    row.expires = this.kernel.now() + 24 * HOUR;
    row.parts = [];
    return ref;
  }
  store(file: MockFile & { blobId: string; mime: string }, owner: string) {
    const { name, bytes, blobId, mime } = file;
    const blob = this.blobs.get(blobId) ?? { name, bytes, blobId, mime, owners: new Set<string>() };
    blob.owners.add(owner);
    this.blobs.set(blobId, blob);
  }
  blob(id: string) {
    this.expire();
    const blob = this.blobs.get(id);
    if (!blob?.owners.size) fail('blob.not_found');
    return blob;
  }
  claim(id: string, owner: string) {
    const ref = this.receipt(id);
    this.blob(ref.blobId).owners.add(owner);
    this.cancel(id);
    return ref;
  }
  release(owner: string) {
    for (const [id, blob] of this.blobs) {
      blob.owners.delete(owner);
      if (!blob.owners.size) this.blobs.delete(id);
    }
  }
  cancel(id: string) {
    if (this.pending.delete(id)) this.release(id);
  }
  measure() {
    this.expire();
    let bytes = 0;
    for (const blob of this.blobs.values()) bytes += blob.bytes.byteLength;
    return { blobsBytes: bytes, blobCount: this.blobs.size };
  }
}
