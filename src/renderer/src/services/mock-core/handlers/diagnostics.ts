import { MOCK_CRASH_ENVELOPE } from '../../../mocks/crash-envelope';
import { fail, optionalKey, result } from '../kernel';
import type { MockContext, MockHandlers } from './types';

function hostOf(address: unknown): string | undefined {
  return typeof address === 'string' && URL.canParse(address) ? new URL(address).host : undefined;
}

function uploadStatus({ state }: MockContext) {
  const endpointHost = hostOf(state.setting('diagnostics.crashUpload.endpoint'));
  return {
    enabled: state.setting('diagnostics.crashUpload.enabled') === true,
    ...(endpointHost === undefined ? {} : { endpointHost }),
    queued: 0,
  };
}

/**
 * `diagnostics.*` and what L29 adds to `app.*`. A browser measures nothing, writes no report and
 * has no dialog of the system, so it says that (AGENTS.md rule 12).
 */
export const diagnosticsHandlers: MockHandlers = {
  'app.crashUploadStatus': (_input, ctx) => uploadStatus(ctx),
  'app.previewCrashEnvelope': () => ({ envelope: MOCK_CRASH_ENVELOPE }),
  'app.exportDiagnostics': () => fail('core.no_host', 'os.pickFolder'),
  'app.prepareRemoval': () => fail('core.no_host', 'os.confirm'),
  'diagnostics.perf': () => ({ samples: [], slow: [] }),
  'diagnostics.perfLive': async function* (_input, { kernel, signal }) {
    yield { type: 'heartbeat', at: kernel.iso() };
    if (!signal || signal.aborted) return;
    await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
  },
  'diagnostics.mark': (input, { kernel }) =>
    kernel.once(optionalKey(input), 'diagnostics.mark', () => result({ ok: true }, kernel.head)),
};
