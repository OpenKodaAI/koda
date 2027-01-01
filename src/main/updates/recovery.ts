import { existsSync, readdirSync, statSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { KodaError } from '@koda/contracts/errors';
import {
  PreUpdateBackupSchema,
  RESTORE_REQUEST_FILE,
  RestoreRequestSchema,
  type RestoreRequest,
} from '@koda/contracts/restore-request';
import type { UpdateRecovery } from '@koda/contracts/views/release';
import { readPlain, writePrivate } from '../crash/files';
import type { UpdateMemory } from './memory';
import { compareVersions } from './version';

type Request = Extract<RestoreRequest, { op: 'go-back' }>;
export interface Recovery extends UpdateRecovery {
  /** The name of the copy in `backups/`. */
  backup: string;
}

const COPY = /^pre-update-(.+)-(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)(\d{3})Z\.db$/;

/**
 * The way back from `leaving`, from the copies that the Core made before it changed the database
 * (L02 §5.8). `mine` is the version that runs: when it is older than `leaving`, it can only open a copy
 * of its own or an older version.
 */
export function readRecovery(
  dataDir: string,
  mine: string,
  leaving: string = mine,
): Recovery | undefined {
  const folder = join(dataDir, 'backups');
  let names: string[];
  try {
    names = readdirSync(folder);
  } catch {
    return undefined;
  }
  const found = names.flatMap((backup): Recovery[] => {
    const [, previousVersion, y, mo, d, h, mi, s, ms] = COPY.exec(backup) ?? [];
    if (!previousVersion || !PreUpdateBackupSchema.safeParse(backup).success) return [];
    if (compareVersions(previousVersion, leaving) >= 0) return [];
    if (compareVersions(previousVersion, mine) > 0) return [];
    try {
      const backupBytes = statSync(join(folder, backup)).size;
      const updatedAt = new Date(`${y}-${mo}-${d}T${h}:${mi}:${s}.${ms}Z`).toISOString();
      return [{ version: leaving, previousVersion, updatedAt, backupBytes, backup }];
    } catch {
      return [];
    }
  });
  return found.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))[0];
}

export interface GoBackDeps {
  dataDir: string;
  appVersion: string;
  memory: UpdateMemory;
  now(): number;
  /** "You lose everything since …" in a window of the system. */
  confirm(recovery: Recovery): Promise<boolean>;
  /**
   * How the person gets the earlier version, whose number can be unknown (`''`). `first`: right after the person asked, so its page opens
   * by itself.
   */
  steps(previousVersion: string, first: boolean): Promise<'quit' | 'stay'>;
  /** Nothing was changed. */
  failed(): Promise<void>;
  /** Ends the Core and starts it once more. */
  restartCore(): void;
  quit(): void;
  log(message: string): void;
}

/** "Go back" (L29 §5.5), as far as main does it. The Core changes the files at its next start. */
export class GoBack {
  private asked: Request | undefined;
  private asking = false;

  constructor(private readonly deps: GoBackDeps) {}

  recovery(leaving?: string): Recovery | undefined {
    return readRecovery(this.deps.dataDir, this.deps.appVersion, leaving);
  }

  /** Asks the person and leaves the request. The caller answers before `restartCore` ends the Core. */
  async request(version: string, leaving?: string): Promise<void> {
    const { deps } = this;
    const recovery = this.recovery(leaving);
    if (this.asking || recovery?.previousVersion !== version)
      throw new KodaError('update.no_recovery');
    this.asking = true;
    try {
      if (!(await deps.confirm(recovery))) throw new KodaError('rpc.cancelled');
      const request: Request = {
        ...{ op: 'go-back', backup: recovery.backup, leaving: recovery.version },
        requestedAt: new Date(deps.now()).toISOString(),
      };
      // First: a cut after the request would otherwise offer the bad version again.
      await deps.memory.setRolledBack(recovery.version);
      try {
        await writePrivate(this.file, JSON.stringify(request));
      } catch (error) {
        await deps.memory.setRolledBack(undefined).catch(() => undefined);
        throw error;
      }
      this.asked = request;
    } catch (error) {
      if (error instanceof KodaError) throw error;
      const full = (error as NodeJS.ErrnoException).code === 'ENOSPC';
      throw new KodaError(full ? 'storage.disk_full' : 'core.internal');
    } finally {
      this.asking = false;
    }
  }

  /**
   * The Core ended because this version would change the data of the earlier one (exit code 76). That is
   * also so at every later start of this version, until the earlier one is there.
   */
  async wentBack(): Promise<void> {
    const request = this.asked ?? (await this.read());
    await this.tellSteps(request, true);
  }

  /** A Core is there. After a request that means: this version can use the earlier data, or it failed. */
  async coreReady(): Promise<void> {
    const request = this.asked;
    if (!request) return;
    const stamp = request.requestedAt.replace(/[-:.]/g, '');
    const kept = `rolled-back-${request.leaving}-${stamp}.db`;
    if (!existsSync(join(this.deps.dataDir, 'backups', kept))) {
      this.asked = undefined;
      this.deps.log('going back failed');
      await this.deps.memory.setRolledBack(undefined).catch(() => undefined);
      return this.deps.failed();
    }
    // The earlier version runs already: its database was too new, and now it fits.
    if (request.leaving !== this.deps.appVersion) {
      this.asked = undefined;
      return;
    }
    await this.tellSteps(request, false);
  }

  private async tellSteps(request: Request | undefined, waits: boolean): Promise<void> {
    const { deps } = this;
    const first = this.asked !== undefined;
    this.asked = undefined;
    const previous = COPY.exec(request?.backup ?? '')?.[1] ?? '';
    if ((await deps.steps(previous, first)) === 'quit') return deps.quit();
    // The person keeps this version, with the data of the earlier one.
    await deps.memory.setRolledBack(undefined).catch(() => undefined);
    if (!waits) return;
    await rm(this.file, { force: true });
    deps.restartCore();
  }

  private get file(): string {
    return join(this.deps.dataDir, RESTORE_REQUEST_FILE);
  }

  private async read(): Promise<Request | undefined> {
    try {
      const text = (await readPlain(this.file, 4_096))?.toString('utf8') ?? '';
      const request = RestoreRequestSchema.parse(JSON.parse(text));
      return request.op === 'go-back' ? request : undefined;
    } catch {
      return undefined;
    }
  }
}
