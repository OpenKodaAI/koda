import { join } from 'node:path';
import { BlobIdSchema } from '@koda/contracts/entities/storage';

/** Paths under the data dir this module owns or wipes (L02 §5.1). */
export interface StorageLayout {
  root: string;
  db: string;
  next: string;
  /** Commit marker of a pending replacement or wipe (L02 §4.4 `swapping`, §5.11). */
  replaceMarker: string;
  blobs: string;
  blobsTmp: string;
  blobsSha: string;
  backups: string;
  preMigrate: string;
  daily: string;
  manual: string;
  logs: string;
  cache: string;
  agentCache: string;
  tmp: string;
}

export function storageLayout(root: string): StorageLayout {
  const backups = join(root, 'backups');
  const blobs = join(root, 'blobs');
  return {
    root,
    db: join(root, 'koda.db'),
    next: join(root, 'koda.db.next'),
    replaceMarker: join(root, 'koda.replace.json'),
    blobs,
    blobsTmp: join(blobs, '.tmp'),
    blobsSha: join(blobs, 'sha256'),
    backups,
    preMigrate: join(backups, 'pre-migrate'),
    daily: join(backups, 'daily'),
    manual: join(backups, 'manual'),
    logs: join(root, 'logs'),
    cache: join(root, 'cache'),
    agentCache: join(root, 'cache', 'agents'),
    tmp: join(root, 'tmp'),
  };
}

/** `blobs/sha256/<h0-1>/<h2-3>/<hex>` (L02 §5.1). */
export function blobPath(layout: StorageLayout, hex: string): string {
  return join(layout.blobsSha, hex.slice(0, 2), hex.slice(2, 4), hex);
}

/** The hex of a `blb_<sha256 hex>` id (contract `BlobIdSchema`), `undefined` for anything else. */
export function blobHex(id: string): string | undefined {
  return BlobIdSchema.safeParse(id).success ? id.slice('blb_'.length) : undefined;
}
