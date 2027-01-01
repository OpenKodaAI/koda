import { createHash } from 'node:crypto';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { isDeepStrictEqual } from 'node:util';
import Database from 'better-sqlite3';
import * as z from 'zod';
import {
  ARCHIVE_AGENTS_MAX,
  ArchiveAgentSchema,
  ArchiveIdSchema,
  BlobIdSchema,
  ImportAgentsIncludeSchema,
} from '@koda/contracts/entities/storage';
import { KodaError, type IdGenerator } from '../kernel';
import type { WriteTx } from '../db';
import { inspectArchive, type InspectedArchive } from './archive-inspect';
import { ARCHIVE_LIMITS } from './archive-check';
import { openZipEntry, type ZipEntry } from './zip-read';
import type { ArchiveRegistry } from './imports';
import type { StorageLayout } from './layout';
import type { JobRunner, Jobs, DiskMonitor, JobContext } from './ports';
import type { KnownSchemas } from './schema-hash';

const input = z.object({
  archiveId: ArchiveIdSchema,
  agentIds: z.array(ArchiveAgentSchema.shape.id).min(1).max(ARCHIVE_AGENTS_MAX),
  include: ImportAgentsIncludeSchema,
});

export interface AgentArchiveSource {
  clientId: string;
  jobId: string;
  agentIds: readonly string[];
  include: z.output<typeof ImportAgentsIncludeSchema>;
  conn: Pick<WriteTx['conn'], 'prepare'>;
  maxBytes: number;
  blob(id: string): { size: number; open(): Readable };
  progress(done: number): void;
}
export interface AgentImportTarget {
  /** Resolves after all selected reviews have committed together. */
  stageArchive(source: AgentArchiveSource): Promise<void>;
}
export type ImportAgents = (request: z.input<typeof input>, clientId: string) => { jobId: string };

interface Deps {
  registry: ArchiveRegistry;
  ids: IdGenerator;
  disk: DiskMonitor;
  layout: StorageLayout;
  schemas: KnownSchemas;
  jobs: Jobs;
  runner: JobRunner;
}
type Grant = z.output<typeof input> & { clientId: string };

function invalid(): never {
  throw new KodaError('export.invalid_archive');
}

async function* read(zip: string, entry: ZipEntry, hex: string) {
  const hash = createHash('sha256');
  let size = 0;
  try {
    for await (const part of openZipEntry(zip, entry)) {
      if (!Buffer.isBuffer(part)) invalid();
      hash.update(part);
      size += part.length;
      yield part;
    }
  } catch {
    invalid();
  }
  if (size !== entry.size || hash.digest('hex') !== hex) invalid();
}

/** A digest is useful only when this archive actually contains its bytes. An existing
 * workspace copy must never let a foreign manifest claim a local blob. */
function blobReader(archive: InspectedArchive) {
  const entries = new Map(archive.entries.map((e) => [e.name, e]));
  const listed = new Map(archive.manifest.entries.map((e) => [e.path, e]));
  return (id: string) => {
    if (!BlobIdSchema.safeParse(id).success) invalid();
    const hex = id.slice(4);
    const name = `blobs/sha256/${hex.slice(0, 2)}/${hex.slice(2, 4)}/${hex}`;
    const entry = entries.get(name);
    if (!entry || listed.get(name)?.sha256 !== hex) invalid();
    return {
      size: entry.size,
      open: () => Readable.from(read(archive.zipPath, entry, hex), { objectMode: false }),
    };
  };
}

function selection(deps: Deps, grant: Grant) {
  const archive = deps.registry.get(grant.archiveId, grant.clientId);
  const ids = new Set(archive.result.agents.map((a) => a.id));
  if (
    new Set(grant.agentIds).size !== grant.agentIds.length ||
    grant.agentIds.some((id) => !ids.has(id))
  )
    invalid();
  deps.disk.assertWritable();
  return archive;
}

async function stage(
  deps: Deps,
  grant: Grant,
  jobId: string,
  ctx: JobContext,
  target: AgentImportTarget,
) {
  const original = selection(deps, grant);
  // The selected file may have been replaced since inspection. Only a fresh detached copy of
  // the same verified manifest is safe to open, including on a second use of this handle.
  const archive = await inspectArchive({
    zipPath: original.zipPath,
    dir: join(deps.layout.tmp, 'agent-source-' + deps.ids.ulid()),
    freeBytes: deps.disk.freeBytes(),
    schemas: deps.schemas,
  });
  try {
    if (
      !isDeepStrictEqual(archive.manifest, original.manifest) ||
      selection(deps, grant) !== original
    )
      invalid();
    const conn = new Database(archive.dbFile, { readonly: true, fileMustExist: true });
    try {
      conn.pragma('trusted_schema = OFF');
      conn.pragma('temp_store = MEMORY');
      conn.pragma('query_only = ON');
      await target.stageArchive({
        jobId,
        agentIds: grant.agentIds,
        clientId: grant.clientId,
        include: grant.include,
        conn,
        blob: blobReader(archive),
        maxBytes: ARCHIVE_LIMITS.maxTotalBytes,
        progress: (done) =>
          ctx.setProgress({ phase: 'agents', done, total: grant.agentIds.length }),
      });
    } finally {
      conn.close();
    }
  } finally {
    rmSync(archive.dir, { recursive: true, force: true });
  }
}

export function installAgentImport(deps: Deps, target: AgentImportTarget): ImportAgents {
  const grants = new Map<string, Grant>();
  const kind = 'storage.importAgents';
  deps.jobs.onChange((id) => {
    if (grants.has(id) && deps.jobs.get(id)?.status === 'cancelled') grants.delete(id);
  });
  deps.runner.register(kind, async (job, ctx) => {
    const grant = grants.get(job.id);
    if (!grant) throw new KodaError('path.grant_invalid');
    grants.delete(job.id);
    await stage(deps, grant, job.id, ctx, target);
  });
  return (value, clientId) => {
    const parsed = input.safeParse(value);
    if (!parsed.success) invalid();
    const grant = { ...parsed.data, clientId };
    selection(deps, grant);
    // Durable jobs describe progress. The handle and client binding live only in this boot.
    const { id } = deps.jobs.enqueue({ kind, maxAttempts: 1 });
    grants.set(id, grant);
    deps.runner.poke();
    return { jobId: id };
  };
}
