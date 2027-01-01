import type { blockReader } from './block';
import type { Stats } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import type { Readable } from 'node:stream';
import type { Artifact, ArtifactType } from '@koda/contracts/entities/artifacts';
import type { MainCallParams, MainCallResult } from '@koda/contracts/host-bridge';
import type { LinkArtifact } from '@koda/contracts/link/shared';
import type { Principal } from '@koda/contracts/principal';
import type { ContextCaller, ContextService } from '@koda/contracts/rpc/context-service';
import type { ChangeFeed, Db, EventPublisher, WriteTx } from '../db';
import type { Clock, IdGenerator, Logger } from '../kernel';
import type { SearchSource } from '../search';
import type { AgentAccounting, Blobs, KeyedMutex } from '../storage';

type Access = 'read' | 'write';
export interface ArtifactFile {
  real: string;
  ref: string;
  stat: Stats;
  fh: FileHandle;
}
export interface ArtifactFiles {
  openFile(root: string, path: string, access: Access): Promise<ArtifactFile>;
  withDirectory<T>(
    root: string,
    path: string,
    access: Access,
    fn: (v: Omit<ArtifactFile, 'fh'>, recheck: () => Promise<void>) => Promise<T>,
  ): Promise<T>;
  review(path: string, stat: Stats): 'allow' | 'deny' | { fingerprint: string };
}
export interface ArtifactRootProof {
  artifactId: string;
  agentId: string;
  root: string;
  rootKey: string;
  fileKey: string | null;
  path: string;
  hash: string;
}
export interface ArtifactBridge {
  reveal(path: string): Promise<void>;
  open(path: string): Promise<void>;
  confirmPage(path: string): Promise<boolean>;
  confirmWorkbook(path: string): Promise<'open' | 'reveal' | 'cancel'>;
  openUrl(url: string): Promise<void>;
  trash(path: string): Promise<void>;
  save(
    title: string,
    source: { blobId?: string; path?: string; hash: string; size: number; check(): void },
  ): Promise<string>;
}
export interface ArtifactRun {
  changedPaths?: ReadonlySet<string>;
  current?: (path: string, stat: Stats) => boolean;
  movedTo?: string;
  runId?: string;
  conversationId?: string;
  conversationLabel?: string;
  external?: boolean;
  task?: { id: string; label: string };
}
export interface ArtifactWrite extends ArtifactRun {
  agentId: string;
  path: string;
  author: 'agent' | 'external' | 'user';
  summary?: string;
}
export interface ArtifactCreate extends ArtifactRun {
  agentId: string;
  path: string;
  content?: Uint8Array | string;
  fromPath?: string;
  summary?: string;
  type?: ArtifactType;
  title?: string;
}
export interface ArtifactScan {
  added: number;
  changed: number;
  missing: number;
}
/** The session of a host whose log shows the files (R29). */
export interface ArtifactMirror {
  hostId: string;
  sessionId: string;
  conversationId: string;
  agentId: string;
  runId: string;
}
/** Files that travel between the two Cores beside the event that shows them (R4909). */
export interface MirroredArtifacts {
  /** On the host: what these files are now. One that is gone, or of a host itself, is left out. */
  of(ids: readonly string[]): LinkArtifact[];
  /** On the desktop, in the transaction of the page. Throws for a file that is not its host's. */
  keep(tx: WriteTx, from: ArtifactMirror, files: readonly LinkArtifact[]): void;
}
export interface FrameFile {
  name: string;
  size: number;
  read(limit: number): Promise<Buffer>;
  copy(append: (data: Uint8Array) => Promise<void>): Promise<void>;
}
export interface ArtifactSnapshot {
  artifact: Artifact;
  version: number;
  blobId: string;
  check(): void;
  files(): AsyncIterable<FrameFile>;
}
export interface InlinePage {
  source: string;
  artifactId: string;
  version: number;
  check(): void;
  make(): Promise<{ data: Uint8Array; omitted: string[] }>;
}
export interface FrameDeps extends Pick<
  ArtifactDeps,
  'clock' | 'readBlob' | 'dataDir' | 'files' | 'accounting' | 'workerPath' | 'feed'
> {
  random(size: number): Uint8Array;
  inlinePage(input: InlinePage): Promise<{ blobId: string; omitted: string[] }>;
  mcpResource?(
    uri: string,
    caller: ContextCaller,
  ): Promise<{ html: string; connectDomains: string[]; check(): void } | null>;
}
export type FrameRegistration = Parameters<ContextService<'frames'>['register']>[0];
export interface ArtifactFrames {
  url(input: ArtifactSnapshot, clientId: string): Promise<string>;
  register?(
    input: FrameRegistration,
    caller: ContextCaller,
    source?: ArtifactSnapshot,
  ): ReturnType<ContextService<'frames'>['register']>;
  stop?(): Promise<void>;
  inline(input: ArtifactSnapshot): Promise<{ blobId: string; omitted: string[] }>;
  resolve(
    input: MainCallParams<'artifacts.resolveFrame'>,
  ): Promise<MainCallResult<'artifacts.resolveFrame'>>;
}
export interface ArtifactWatch {
  (root: string, changed: (path: string | null) => void, error: () => void): () => void;
}
export interface ArtifactDeps extends EventPublisher {
  db: Db;
  feed: ChangeFeed;
  clock: Clock;
  ids: IdGenerator;
  logger: Logger;
  dataDir: string;
  blobs: Blobs;
  accounting: Pick<
    AgentAccounting,
    'reserve' | 'reserveWorkspace' | 'applyDelta' | 'ensureMeasured' | 'invalidate' | 'recount'
  >;
  mutex: KeyedMutex;
  agents: {
    output(agentId: string): string | undefined;
    configuredOutput?(agentId: string): string | undefined;
    ids(): Iterable<string>;
    watchable?(agentId: string): boolean;
    name(agentId: string): string;
    assertAccess(agentId: string, principal: Principal, access: Access): void;
  };
  authority: {
    issue(proof: ArtifactRootProof): string | null;
    accepts(proof: ArtifactRootProof, tag: string): boolean;
  };
  files: ArtifactFiles;
  media: {
    officeType(extension: string): string | undefined;
    officeMime(files: readonly { name: string; bytes: Buffer }[]): string | undefined;
    probe(
      header: Uint8Array,
      name: string,
      signal?: AbortSignal,
    ): Promise<{ mime: string; flags: { executable?: boolean | undefined } }>;
  };
  bridge: ArtifactBridge | null;
  download(input: {
    artifactId: string;
    version: number;
    principal: Principal;
    source: Readable;
    hash: string;
    size: number;
    mime: string;
  }): Promise<string>;
  readBlob(id: string, limit: number): Promise<Buffer>;
  imageUrl(id: string): string;
  taint: {
    tainted(runId: string): boolean;
    markFile(path: string, hash: string, runId: string): void;
  };
  frames?: ArtifactFrames;
  /** Bytes that only a host has. Rejects with `host.offline` without a link. */
  hosts?: { read(hostId: string, blobId: string): Promise<Readable> };
  watch?: ArtifactWatch;
  workerPath?: string | URL;
}

export interface ArtifactsModule {
  service: ContextService<'artifacts'>;
  frames: ContextService<'frames'>;
  search: SearchSource;
  register(input: ArtifactWrite): Promise<Artifact | null>;
  create(input: ArtifactCreate): Promise<Artifact>;
  scan(agentId: string, run?: ArtifactRun): Promise<ArtifactScan>;
  beginCliTurn(agentId: string, output: string): Promise<(run?: ArtifactRun) => Promise<void>>;
  blockSource: ReturnType<typeof blockReader>;
  forRun(agentId: string, run: ArtifactRun): Artifact[];
  mirrored: MirroredArtifacts;
  outputChanged(agentId: string): void;
  refresh(agentId: string): Promise<void>;
  start(): Promise<void>;
  stop(): Promise<void>;
  retain(): Promise<void>;
  trashAgent(agentId: string): Promise<void>;
  releaseAgent(tx: WriteTx, agentId: string): void;
  resolveFrame(
    input: MainCallParams<'artifacts.resolveFrame'>,
  ): Promise<MainCallResult<'artifacts.resolveFrame'>>;
}
