import type { ImportAgents, StorageService } from '../../storage';
import { notImplemented, type Implementer } from './shared';

/**
 * Package P3 (L02, M1 part): `storage.*`, `jobs.watch`, `app.storageStats`, served by the storage
 * module's facade. The L10 agent package owner supplies `storage.importAgents` separately.
 */
export type StorageFacade = StorageService & { importAgents?: ImportAgents };

export function storageRoutes(os: Implementer, storage: StorageFacade | undefined) {
  if (!storage) return stubRoutes(os);
  const { importAgents } = storage;
  const result = <T>(value: T) => ({ value, changeSeq: storage.changeSeq() });
  return {
    storage: {
      stats: os.storage.stats.handler(() => storage.stats()),
      listBackups: os.storage.listBackups.handler(() => storage.listBackups()),
      backup: os.storage.backup.handler(() => result(storage.backup())),
      restore: os.storage.restore.handler(async ({ input }) =>
        result(await storage.restore(input.backupId)),
      ),
      deleteBackup: os.storage.deleteBackup.handler(async ({ input }) =>
        result(await storage.deleteBackup(input.id)),
      ),
      export: os.storage.export.handler(async ({ input, context }) =>
        result(
          await storage.exportData({
            destination: input.destination,
            includeWorkspaceFiles: input.includeWorkspaceFiles,
            clientId: context.clientId,
          }),
        ),
      ),
      inspectImport: os.storage.inspectImport.handler(async ({ input, context }) =>
        result(await storage.inspectImport({ archive: input.archive, clientId: context.clientId })),
      ),
      import: os.storage.import.handler(async ({ input, context }) =>
        result(
          await storage.importData({ archiveId: input.archiveId, clientId: context.clientId }),
        ),
      ),
      importAgents: os.storage.importAgents.handler(
        importAgents
          ? ({ input, context }) => result(importAgents(input, context.clientId))
          : notImplemented('storage.importAgents'),
      ),
      lastImportReport: os.storage.lastImportReport.handler(() => storage.lastImportReport()),
      wipe: os.storage.wipe.handler(async ({ input }) =>
        result(await storage.wipe({ alsoWorkspaceFiles: input.alsoWorkspaceFiles })),
      ),
      checkIntegrity: os.storage.checkIntegrity.handler(({ input }) =>
        result(storage.checkIntegrity(input.full)),
      ),
      rebuildProjections: os.storage.rebuildProjections.handler(({ input }) =>
        result(storage.rebuildProjections(input.which)),
      ),
      recount: os.storage.recount.handler(({ input }) => result(storage.recount(input.agentId))),
      clearCache: os.storage.clearCache.handler(({ input }) =>
        result(storage.clearCache(input.agentId)),
      ),
    },
    jobs: {
      watch: os.jobs.watch.handler(async function* ({ input, signal }) {
        yield* storage.watchJob(input.jobId, signal);
      }),
    },
    app: {
      storageStats: os.app.storageStats.handler(() => storage.appStorageStats()),
    },
  };
}

function stubRoutes(os: Implementer) {
  return {
    storage: {
      stats: os.storage.stats.handler(notImplemented('storage.stats')),
      listBackups: os.storage.listBackups.handler(notImplemented('storage.listBackups')),
      backup: os.storage.backup.handler(notImplemented('storage.backup')),
      restore: os.storage.restore.handler(notImplemented('storage.restore')),
      deleteBackup: os.storage.deleteBackup.handler(notImplemented('storage.deleteBackup')),
      export: os.storage.export.handler(notImplemented('storage.export')),
      inspectImport: os.storage.inspectImport.handler(notImplemented('storage.inspectImport')),
      import: os.storage.import.handler(notImplemented('storage.import')),
      importAgents: os.storage.importAgents.handler(notImplemented('storage.importAgents')),
      lastImportReport: os.storage.lastImportReport.handler(
        notImplemented('storage.lastImportReport'),
      ),
      wipe: os.storage.wipe.handler(notImplemented('storage.wipe')),
      checkIntegrity: os.storage.checkIntegrity.handler(notImplemented('storage.checkIntegrity')),
      rebuildProjections: os.storage.rebuildProjections.handler(
        notImplemented('storage.rebuildProjections'),
      ),
      recount: os.storage.recount.handler(notImplemented('storage.recount')),
      clearCache: os.storage.clearCache.handler(notImplemented('storage.clearCache')),
    },
    jobs: { watch: os.jobs.watch.handler(notImplemented('jobs.watch')) },
    app: { storageStats: os.app.storageStats.handler(notImplemented('app.storageStats')) },
  };
}
