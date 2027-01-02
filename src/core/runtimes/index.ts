/**
 * Runtimes (L05): the runtime interface and the registry; M3 builds `native` only (Q1). CLI
 * adapters arrive at M6 behind the same `Runtime` port.
 */
import type { RuntimeKind } from '@koda/contracts/entities/runtime';
import type { NativeRuntime, Runtime, RuntimeRegistry } from './ports';

export type * from './ports';
export { createRuntimeInstalls, givenLogin, type InstallDeps, type InstallFacts } from './install';
export { createRuntimePolicy, type PolicyFacts, type PolicyTarget } from './policy';
export { remoteMachine, type RemoteHost } from './install/remote';
export { runtimeEnvironment } from './install/environment';
export {
  createExternalRuntimes,
  type AdapterDeps,
  type AdapterLaunch,
  type AdapterRequest,
  type ExternalRuntimes,
} from './adapters';
export {
  createHostRuntimeDispatch,
  type HostRuntimeRun,
  createRuntimeMediation,
  createRuntimeScratch,
  openRuntimeBridge,
  openForwardedRuntimeBridge,
  runRuntimeHelper,
  riskClasses,
  runtimeKindOf,
  type RuntimeAnswer,
  type RuntimeMediation,
  type BridgeReason,
  type ForwardChannel,
  type ForwardReservation,
  type MediationDeps,
} from './policy';
export { createNativeRuntime } from './native/runtime';

/** The registry of L05 §5.1: only `native` at M3. */
export function createRuntimeRegistry(native: NativeRuntime): RuntimeRegistry {
  return {
    get: (kind: RuntimeKind): Runtime | undefined => (kind === 'native' ? native : undefined),
    native: () => native,
  };
}
