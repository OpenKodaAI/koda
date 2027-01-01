import type { KodaClient, KodaInputs } from '@koda/contracts/rpc';
import { phoneRuntime } from '../phone/runtime';
import type { KodaTarget } from '../target';
import { createIpcTransport } from './core-client';
import { selectTransport } from './select';
import type { Transport } from './types';
import { browserWsOptions, createWsTransport } from './ws-client';

export { createIpcTransport, type IpcTransportOptions, type PortLinkFactory } from './core-client';
export { CALL_TIMEOUT_MS, GuardedLink } from './guarded-link';
export { listenForCorePorts, type CorePort } from './port-listener';
export { selectTransport } from './select';
export {
  Emitter,
  realTimers,
  type LinkEvent,
  type Timers,
  type Transport,
  type TransportKind,
} from './types';
export { WS_BACKOFF_MS, backoffDelay } from './retrying-transport';
export {
  createWsTransport,
  devAttachAuthMessage,
  type AttachInfo,
  type WsTransportOptions,
} from './ws-client';

/**
 * Creates this window's transport (L30 §5.1). The mock Core is reached only through the dynamic
 * import below, guarded by the build-time target, so the desktop and PWA bundles drop it (rule 1,
 * sentinel check): the guard compares the define itself, so the minifier removes the branch.
 */
export async function createTransport(
  target: KodaTarget,
  params: URLSearchParams,
): Promise<Transport> {
  const kind = selectTransport(target, params);
  if (kind === 'ipc') {
    const transport = createIpcTransport({
      target: window,
      requestPort: () => window.koda?.requestPort(),
    });
    // The main-process smoke-test port has a different client id. These tests
    // must use the actual window's grants and frame registrations.
    if (__KODA_TEST_HOOKS__) {
      (globalThis as { kodaFrameTest?: unknown }).kodaFrameTest = {
        frameUrl: transport.client.artifacts.frameUrl,
        register: transport.client.frames.register,
        fromPaths: transport.client.uploads.fromPaths,
      };
      (globalThis as { kodaPanelTest?: unknown }).kodaPanelTest = {
        sourceControl: (input: KodaInputs['code']['sourceControl']) =>
          transport.client.code.sourceControl(input),
        diff: (input: KodaInputs['code']['diff']) => transport.client.code.diff(input),
      };
      (globalThis as { kodaTerminalTest?: unknown }).kodaTerminalTest = {
        attachTerminal: (input: KodaInputs['code']['attachTerminal']) =>
          transport.client.code.attachTerminal(input),
      };
    }
    return transport;
  }
  // The guard compares the define itself, as below: each build keeps one of the two.
  if (__KODA_TARGET__ === 'pwa') {
    return phoneRuntime().transport();
  }
  if (kind === 'ws') return createWsTransport(browserWsOptions());
  if (__KODA_TARGET__ === 'web') {
    const { createMockTransport } = await import('../mock-core');
    return createMockTransport({ params });
  }
  throw new Error(`transport ${kind} is not available on target ${target}`);
}

let legacyIpc: Transport | undefined;
let sharedTransport: (() => Transport | undefined) | undefined;

/** The data layer registers its transport so `coreClient` reuses it instead of a second port. */
export function shareTransport(get: () => Transport | undefined): void {
  sharedTransport = get;
}

/**
 * The typed Core client when running in Electron; `undefined` in the browser build. Reuses the
 * data layer's `ipc` transport once it exists, else opens one per page load. Kept for
 * `useCoreInfo` (M0 walking skeleton) until About moves to `useQuery`.
 */
export function coreClient(): KodaClient | undefined {
  if (typeof window === 'undefined' || !window.koda) return undefined;
  const shared = sharedTransport?.();
  if (shared?.kind === 'ipc') return shared.client;
  const bridge = window.koda;
  legacyIpc ??= createIpcTransport({ target: window, requestPort: () => bridge.requestPort() });
  return legacyIpc.client;
}
