/** `core/work/listener`: the loopback server of incoming webhooks (L18 §4.3, §5.5). */
export { createIntake, parseBody, type Intake, type Refusal } from './intake';
export { createListener, type ListenerDeps } from './listener';
export { signHook, verifyHook, type Verdict } from './schemes';
export type {
  HookRequest,
  HookResponse,
  HookRoute,
  ListenLoopback,
  ListenerAddress,
  ListenerRoutes,
  ListenerSettings,
  LoopbackServer,
  RelayedRoutes,
} from './ports';
