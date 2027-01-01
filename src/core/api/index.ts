/** The Core's API: composition root, router and the transports' servers. */
export {
  openCore,
  openCoreWithRestore,
  runVaultCli,
  type Core,
  type CoreOverrides,
  type CorePorts,
  type CoreNetwork,
} from './compose';
export { createSecretRedactor, secretLogRedactor } from './log-redaction';
export {
  buildChildEnv,
  inheritedEnvironment,
  type SecretRedactor,
  type VaultCliIo,
} from '../secrets';
export { listenForDesktop, type LinkListener } from '../host-side/link';
export { environmentsOfUser } from '../host-side/computer';
export { onStopFile } from '../host-side/windows';
export { createInProcessClient } from './client';
export { createPortServer, type SupportedMessagePort } from './message-port';
export { createWsServer } from './ws';
export { createDesktopHost, type DesktopInbox, type DriverPort } from '../computer';
export { createRouter, type KodaRouter, type ModuleFacades, type RouterDeps } from './router';
export { noHostBridge, passThroughGuards } from './port-defaults';
export { bridgeKeyWrapper, createBridgeClient, type BridgeClient } from './host-bridge';
export { createStreamRegistry, CreditWindow } from './streams';
export {
  BOOT_STABLE_AFTER_MS,
  type BootFacts,
  type BootProgress,
  type ClientInfo,
  type CoreStopReason,
} from './compose';
export type { Lifecycle } from './lifecycle';
export type * from './ports';
export { LOOP_WORST, type LoopDelay, type PerfProbe } from '../diagnostics';
export type { RpcContext } from './context';
