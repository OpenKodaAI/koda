import type { KnowledgeBrand, KnowledgeSource } from '@koda/contracts/entities/knowledge';
import type { ContextService } from '@koda/contracts/rpc/context-service';
import type { MediaDelivery } from '../provider-net';
import type { VoicePaths } from '../uploads';
type Browse = ContextService<'knowledge'>['sourceBrowse'];
export type BrowseInput = Parameters<Browse>[0];
export type Listing = Awaited<ReturnType<Browse>>['entries'];
export interface Picked {
  externalId: string;
  name: string;
}
export interface ConnectorFile extends Picked {
  mime: string;
  url?: string | undefined;
}
export interface ConnectorAccount {
  id: string;
  brand: KnowledgeBrand;
  mode: KnowledgeSource['mode'];
  fetchAvailable?: boolean;
  needs?: KnowledgeSource['needs'];
  browse(input: BrowseInput): Promise<Listing>;
  changes?(
    selection: readonly Picked[],
    cursor: string | undefined,
    signal: AbortSignal,
  ): Promise<{ files: ConnectorFile[]; removed?: string[]; cursor?: string }>;
  fetchFile(
    id: string,
    output: string,
    signal: AbortSignal,
  ): Promise<{ bytes: Uint8Array; children?: ConnectorFile[]; url?: string }>;
}
export interface GitRead {
  itemId: string;
  agentId: string;
  source: { path: string } | { url: string; accountId?: string };
  ref: string;
  previous?: string;
  signal: AbortSignal;
}
export interface KnowledgeGit {
  read(input: GitRead): Promise<{
    revision: string;
    truncated?: boolean;
    files: AsyncIterable<{ name: string; bytes: Uint8Array }>;
    removed?: string[];
  }>;
  remove(agentId: string, itemId: string): Promise<void>;
}
export interface Clip {
  mime?: string;
  startMs: number;
  endMs: number;
  audio: Uint8Array;
}
interface Paid {
  agentId: string;
  modelId: string;
  purpose: 'ocr' | 'transcription';
  amount: number;
}
interface Media {
  delivery?: MediaDelivery;
  agentId: string;
  mime: string;
  signal: AbortSignal;
}
export interface KnowledgeSources {
  link(input: { url: string; etag?: string; lastModified?: string; signal: AbortSignal }): Promise<
    | { status: 304 }
    | {
        status: 200;
        url: string;
        bytes: Uint8Array;
        mime: string;
        etag?: string;
        lastModified?: string;
      }
  >;
  allowed(path: string): boolean;
  git: KnowledgeGit;
  accounts(): readonly ConnectorAccount[];
  vision(modelId: string): boolean;
  recognise(input: Media & { modelId: string; image: Uint8Array }): Promise<string>;
  voicePaths(agentId: string): VoicePaths;
  transcribeSegment(input: Media & { modelId: string; audio: Uint8Array }): Promise<string>;
  demux(input: { bytes: Uint8Array; mime: string; signal: AbortSignal }): AsyncIterable<Clip>;
  permit(input: Paid): Promise<boolean>;
  estimateCost(input: Paid): number | null;
}
