import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { ImportReport } from '@koda/contracts/entities/storage';
import { KodaError, type Clock, type IdGenerator } from '../kernel';
import type { InspectedArchive } from './archive-inspect';
import type { Backups } from './backups';
import type { StorageLayout } from './layout';
import type {
  Blobs,
  CoreRestart,
  DiskMonitor,
  FaultPoint,
  ImportSanitizer,
  PrepareSeal,
  JobContext,
} from './ports';
import { stageNext } from './replace';
import type { ReplacementGuard } from './replace-guard';
import { sealReplacement } from './seal';
import { copyWorkspaceEntry } from './workspace-copy';
import { openZipEntry } from './zip-read';

/** L02 §3: an `archiveId` is bound to the client that inspected and valid 30 min. */
export const ARCHIVE_TTL_MS = 30 * 60_000;

interface Staged {
  clientId: string;
  createdAt: number;
  archive: InspectedArchive;
}

export interface ArchiveRegistry {
  add(archive: InspectedArchive, clientId: string): string;
  /** Fails `path.grant_invalid` for an unknown id, another client's or an expired one. */
  get(archiveId: string, clientId: string): InspectedArchive;
  drop(archiveId: string): void;
}

export function createArchiveRegistry(deps: {
  clock: Clock;
  randomToken: () => string;
}): ArchiveRegistry {
  const staged = new Map<string, Staged>();
  const expire = () => {
    for (const [id, s] of staged) {
      if (deps.clock.now() - s.createdAt > ARCHIVE_TTL_MS) {
        rmSync(s.archive.dir, { recursive: true, force: true });
        staged.delete(id);
      }
    }
  };
  return {
    add(archive, clientId) {
      expire();
      const id = deps.randomToken();
      staged.set(id, { clientId, createdAt: deps.clock.now(), archive });
      return id;
    },
    get(archiveId, clientId) {
      expire();
      const s = staged.get(archiveId);
      if (!s || s.clientId !== clientId) throw new KodaError('path.grant_invalid');
      return s.archive;
    },
    drop(archiveId) {
      const s = staged.get(archiveId);
      if (s) rmSync(s.archive.dir, { recursive: true, force: true });
      staged.delete(archiveId);
    },
  };
}

const BLOB_ENTRY = /^blobs\/sha256\/([0-9a-f]{2})\/([0-9a-f]{2})\/([0-9a-f]{64})$/;
const WORKSPACE_ENTRY = /^workspace\/agents\/(.+)$/;

export interface ImportDeps {
  clock: Clock;
  ids: IdGenerator;
  layout: StorageLayout;
  disk: DiskMonitor;
  backups: Backups;
  blobs: Blobs;
  /** `same-machine`: only what is temporary goes, the secrets of the backup open here. */
  sanitizers: (branch: 'foreign' | 'same-machine') => readonly ImportSanitizer[];
  prepareSeal?: PrepareSeal;
  instanceId: () => string;
  workspaceFolder: () => Promise<string>;
  restart: CoreRestart;
  /** Raised when the storage ends its work: for a wipe, or because the Core stops. */
  stopping: AbortSignal;
  /** One replacement at a time (`replace-guard.ts`). */
  guard: ReplacementGuard;
  fault?: FaultPoint;
}

/**
 * `storage.import` (L02 §4.4, §5.10): staging (pre-import backup), preparing (archive database as
 * `koda.db.next`, blobs through the write path, workspace files where absent, without an
 * executable bit), sanitizing and sealing, then the commit marker; the Core restarts.
 */
export async function runImport(
  deps: ImportDeps,
  archive: InspectedArchive,
  ctx: JobContext,
): Promise<void> {
  const fault = async (point: string) => deps.fault?.(point);
  deps.disk.assertWritable();
  ctx.setProgress({ done: 0, total: null, phase: 'backup' });
  await deps.backups.create('pre-import');
  await fault('replace.afterStaging');

  ctx.setProgress({ done: 0, total: archive.entries.length, phase: 'preparing' });
  stageNext(deps.layout, archive.dbFile);
  try {
    let done = 0;
    const skipped: ImportReport['disabled'] = [];
    const agentsRoot = join(await deps.workspaceFolder(), 'agents');
    for (const entry of archive.entries) {
      const blob = BLOB_ENTRY.exec(entry.name);
      if (blob) {
        const hex = blob[3] ?? '';
        if (blob[1] !== hex.slice(0, 2) || blob[2] !== hex.slice(2, 4)) {
          throw new KodaError('export.invalid_archive', { params: { problem: 'blob_path' } });
        }
        await deps.blobs.putFile(openZipEntry(archive.zipPath, entry), `blb_${hex}`);
      }
      const file = WORKSPACE_ENTRY.exec(entry.name);
      if (file && !entry.isDirectory) {
        const rel = file[1] ?? '';
        if ((await copyWorkspaceEntry(archive.zipPath, entry, agentsRoot, rel)) === 'outside') {
          skipped.push({
            kind: 'workspace_file',
            id: rel.slice(0, 256),
            labelKey: 'storage.import.file_skipped',
          });
        }
      }
      ctx.setProgress({ done: ++done, total: archive.entries.length, phase: 'preparing' });
    }
    ctx.setProgress({ done: 0, total: null, phase: 'sealing' });
    await sealReplacement(deps.layout, deps, {
      source: 'import',
      instanceId: deps.instanceId(),
      sanitizers: deps.sanitizers('foreign'),
      reported: skipped,
    });
  } catch (error) {
    if (!existsSync(deps.layout.replaceMarker)) rmSync(deps.layout.next, { force: true });
    throw error;
  }
  await fault('replace.afterRename');
  rmSync(archive.dir, { recursive: true, force: true });
  // A wipe that waited for this import asks for the restart when it is done. An earlier one would cut
  // its steps (R5720). A Core that stops carries the import out when it starts again.
  if (!deps.stopping.aborted) deps.restart.request('import');
}
