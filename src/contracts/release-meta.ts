import { USER_WAIT_TIMEOUT_MS, type ProcedureMeta } from './procedure-meta';

/** Metadata of `updates.*`, `diagnostics.*` and what L29 adds to `app.*`. Zod-free. */

const version = { since: '0.12', sensitive: false } as const;
const query = { ...version, kind: 'query', access: 'local-only' } as const;
const command = {
  ...version,
  kind: 'command',
  access: 'local-only',
  maxInputBytes: 16_384,
} as const;
/** Waits for a dialog of the system. */
const asks = { ...command, nativeConfirm: true, timeoutMs: USER_WAIT_TIMEOUT_MS } as const;
/** An update can be what frees the disk or repairs the app. */
const always = { ...command, allowedAtCriticalDisk: true } as const;

export const releaseMeta = {
  'updates.status': { ...version, kind: 'stream', access: 'remote-allowed', scope: 'read' },
  'updates.check': { ...always, idempotent: true },
  'updates.download': { ...command, idempotent: true },
  'updates.install': always,
  'updates.openDownloadPage': { ...always, idempotent: true },
  'updates.recovery': query,
  'updates.goBack': { ...asks, allowedAtCriticalDisk: true },
  'app.exportDiagnostics': asks,
  'app.crashUploadStatus': { ...query, topics: () => ['app', 'settings'] },
  'app.previewCrashEnvelope': query,
  'app.prepareRemoval': { ...asks, allowedAtCriticalDisk: true },
  'diagnostics.perf': query,
  'diagnostics.perfLive': { ...version, kind: 'stream', access: 'local-only' },
  'diagnostics.mark': { ...command, idempotent: true, allowedAtCriticalDisk: true },
} as const satisfies Record<string, ProcedureMeta>;
