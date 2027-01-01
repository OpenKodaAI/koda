import type { ReleaseServices } from '@koda/contracts/rpc/connection-service';
import { call, type Implementer } from './shared';

/**
 * `updates.*`, `diagnostics.*` and what L29 adds to `app.*`. A method its module has not built yet
 * answers `rpc.not_found` and is not advertised.
 */
export function releaseRoutes(os: Implementer, r: ReleaseServices = {}) {
  const { updates, diagnostics, app } = r;
  return {
    updates: {
      status: os.updates.status.handler(call('updates.status', updates?.status)),
      check: os.updates.check.handler(call('updates.check', updates?.check)),
      download: os.updates.download.handler(call('updates.download', updates?.download)),
      install: os.updates.install.handler(call('updates.install', updates?.install)),
      openDownloadPage: os.updates.openDownloadPage.handler(
        call('updates.openDownloadPage', updates?.openDownloadPage),
      ),
      recovery: os.updates.recovery.handler(call('updates.recovery', updates?.recovery)),
      goBack: os.updates.goBack.handler(call('updates.goBack', updates?.goBack)),
    },
    diagnostics: {
      perf: os.diagnostics.perf.handler(call('diagnostics.perf', diagnostics?.perf)),
      perfLive: os.diagnostics.perfLive.handler(
        call('diagnostics.perfLive', diagnostics?.perfLive),
      ),
      mark: os.diagnostics.mark.handler(call('diagnostics.mark', diagnostics?.mark)),
    },
    app: {
      exportDiagnostics: os.app.exportDiagnostics.handler(
        call('app.exportDiagnostics', app?.exportDiagnostics),
      ),
      crashUploadStatus: os.app.crashUploadStatus.handler(
        call('app.crashUploadStatus', app?.crashUploadStatus),
      ),
      previewCrashEnvelope: os.app.previewCrashEnvelope.handler(
        call('app.previewCrashEnvelope', app?.previewCrashEnvelope),
      ),
      prepareRemoval: os.app.prepareRemoval.handler(
        call('app.prepareRemoval', app?.prepareRemoval),
      ),
    },
  };
}
