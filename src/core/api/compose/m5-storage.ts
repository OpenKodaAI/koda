import { open, realpath } from 'node:fs/promises';
import type { Db } from '../../db';
import { KodaError } from '../../kernel';
import type { McpLauncherDeps } from '../../mcp';
import type { Blobs } from '../../storage';
import { sha256Hex } from '../../workspace';

const MAX_LOCK_BYTES = 16 * 1024 * 1024;

function invalidLock(): never {
  throw new KodaError('mcp.install_failed');
}

async function readLock(path: string, id: string) {
  if ((await realpath(path)) !== path) invalidLock();
  const file = await open(path, 'r');
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > MAX_LOCK_BYTES) invalidLock();
    const bytes = Buffer.alloc(info.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset);
      if (!bytesRead) invalidLock();
      offset += bytesRead;
    }
    if ('blb_' + sha256Hex(bytes) !== id) invalidLock();
    return bytes;
  } finally {
    await file.close();
  }
}

export function createMcpLocks(db: Db, blobs: Blobs): McpLauncherDeps['locks'] {
  const owner = (id: string) => ({ kind: 'mcp_lock' as const, id });
  const held = db.conn.prepare(`select 1 from blob_refs r join mcp_servers s
 on s.id=r.owner_id and s.lock_blob_id=r.blob_id
 where r.owner_kind='mcp_lock' and r.blob_id=? limit 1`);
  return {
    async put(bytes, ownerId) {
      if (bytes.length > MAX_LOCK_BYTES) invalidLock();
      // A failed review never reaches the server writer. The GC grace protects the staged
      // digest without leaking a ref or disturbing an older lock held by the same owner.
      const provisional = { kind: 'export' as const, id: 'mcp-review:' + ownerId };
      const result = await blobs.put(bytes, provisional, {
        maxBytes: MAX_LOCK_BYTES,
        bind: (tx, id) => blobs.removeRef(tx, id, provisional),
      });
      return result.id;
    },
    async get(id) {
      if (!held.get(id) || blobs.info(id)?.status !== 'ok') invalidLock();
      return readLock(blobs.pathOf(id), id).catch(invalidLock);
    },
    retain(tx, id, ownerId) {
      if (blobs.info(id)?.status !== 'ok') invalidLock();
      blobs.addRef(tx, id, owner(ownerId));
    },
    drop(tx, id, ownerId) {
      blobs.removeRef(tx, id, owner(ownerId));
    },
  };
}
export { mcpStoragePaths } from './m5-storage-paths';
