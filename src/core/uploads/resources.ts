import type { DropIdentity } from '@koda/contracts/host-bridge';
import type { Stats } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import type { Db, ChangeFeed } from '../db';
import type { Clock, IdGenerator } from '../kernel';
import type { AgentQuota, ArchiveLimits, Blobs, PathGrants } from '../storage';
import type { MediaWorker } from './media';

export type FileIdentity = DropIdentity;
export interface UploadFiles {
  dataDir: string;
  withUploadDir<T>(path: string, fn: (ref: string) => Promise<T>): Promise<T>;
  paths: Pick<PathGrants, 'redeem'>;
  openFile(path: string, write: boolean): Promise<{ fh: FileHandle; real: string; stat: Stats }>;
  readZip(
    path: string,
    limits: ArchiveLimits,
    signal?: AbortSignal,
  ): Promise<readonly { name: string; bytes: Buffer }[]>;
}

export interface UploadStore {
  reconcileWorkerPath?: URL | string;
  db: Db;
  blobs: Blobs;
  clock: Clock;
}

export interface UploadResources extends UploadStore, UploadFiles {
  ids: IdGenerator;
  feed: ChangeFeed;
  media: MediaWorker;
  quota: AgentQuota & { ensureMeasured(agentId: string): Promise<void> };
  mutex: { run<T>(key: string, fn: () => Promise<T> | T): Promise<T> };
}
