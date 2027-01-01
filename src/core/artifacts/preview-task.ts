import type { MessagePort } from 'node:worker_threads';
import type { ArtifactType, ArtifactContent } from '@koda/contracts/entities/artifacts';

export interface InlineTask {
  type: 'page-inline';
  bytes: Uint8Array;
  limit: number;
  port: MessagePort;
}
export const MAX_INLINE_DOCUMENT = 10_000_000;
export const MAX_INLINE_FILE = 5_000_000;

export interface PreviewTask {
  type: ArtifactType;
  title: string;
  purpose: 'viewer' | 'thumbnail';
  bytes: Uint8Array;
  src: string;
  slides?: { name: string; bytes: Uint8Array }[];
}
export type ContentOf<T extends ArtifactType> = Extract<ArtifactContent, { type: T }>;
export type Block = ContentOf<'page'>['blocks'][number];
