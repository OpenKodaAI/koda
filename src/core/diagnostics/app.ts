import type { ReleaseServices } from '@koda/contracts/rpc/connection-service';
import type { CrashSender } from '@koda/contracts/entities/release';
import { parseDsn } from '@koda/contracts/security/crash-envelope';
import type { CrashReporter } from './crash';
import type { createDiagnosticsExport } from './export';
import type { Removal } from './removal';

export interface AppPartDeps {
  crash: CrashReporter;
  exportDiagnostics: ReturnType<typeof createDiagnosticsExport>;
  removal: Removal;
  /** The two settings of the crash reports. `endpoint` is the one in force. */
  reports(): { enabled: boolean; endpoint: string };
  /** Main sends, so it knows. Undefined: this Core has no main. */
  sender?: (() => Promise<CrashSender>) | undefined;
  changeSeq(): number;
}

/** What L29 adds to `app.*`. */
export function createReleaseApp(deps: AppPartDeps) {
  const { changeSeq } = deps;
  return {
    async exportDiagnostics({ destination, includeCrashDumps = false }, caller) {
      const value = await deps.exportDiagnostics(
        { destination, includeCrashDumps },
        caller.clientId,
      );
      return { value, changeSeq: changeSeq() };
    },
    async crashUploadStatus() {
      const { enabled, endpoint } = deps.reports();
      const host = parseDsn(endpoint)?.host;
      return {
        enabled,
        ...(host === undefined ? {} : { endpointHost: host }),
        ...(deps.sender ? await deps.sender() : { queued: 0 }),
      };
    },
    previewCrashEnvelope: () => Promise.resolve({ envelope: deps.crash.preview() }),
    async prepareRemoval({ wipeData, forgetHosts }, caller) {
      const value = await deps.removal.prepare({ wipeData, forgetHosts }, caller.clientId);
      return { value, changeSeq: changeSeq() };
    },
  } satisfies ReleaseServices['app'];
}
