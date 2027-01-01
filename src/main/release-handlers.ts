import type { BridgeParams, BridgeResult, CoreToMainMethod } from '@koda/contracts/host-bridge';

type ReleaseMethod = Extract<CoreToMainMethod, `update.${string}` | `crash.${string}`>;

/** Main's answers for the updater and the crash reports (L29 §3). */
export type ReleaseHandlers = {
  [M in ReleaseMethod]: (params: BridgeParams<M>) => Promise<BridgeResult<M>>;
};
