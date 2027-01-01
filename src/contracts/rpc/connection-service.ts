import type { ContextCaller } from './context-service';
import type { KodaInputs, KodaOutputs } from './index';

export interface ConnectionCaller extends ContextCaller {
  signal?: AbortSignal | undefined;
}
type Namespace =
  | 'mcp'
  | 'integrations'
  | 'code'
  | 'runtimes'
  | 'providers'
  | 'tasks'
  | 'taskSources'
  | 'workflow'
  | 'automations'
  | 'routines'
  | 'eventSubscriptions'
  | 'bridge'
  | 'channels'
  | 'workers'
  | 'notifications'
  | 'search'
  | 'reports'
  | 'usage'
  | 'status'
  | 'updates'
  | 'diagnostics'
  | 'app';
type Methods<I, O> = {
  [K in keyof I & keyof O]: (input: I[K], caller: ConnectionCaller) => O[K] | Promise<O[K]>;
};
type Service<N extends Namespace> = Methods<KodaInputs[N], KodaOutputs[N]>;
/** `code.cloneOnHost` belongs to the hosts (`HostServices`). */
export type CodeService = Omit<Service<'code'>, 'cloneOnHost'>;
export type RuntimesService = Service<'runtimes'>;
export type SubscriptionService = Pick<Service<'providers'>, 'subscriptionOptions'>;
export type McpService = Service<'mcp'>;
export type IntegrationsService = Service<'integrations'>;

/** L17: one module serves the three. */
export interface WorkServices {
  tasks?: Partial<Service<'tasks'>>;
  taskSources?: Partial<Service<'taskSources'>>;
  workflow?: Partial<Service<'workflow'>>;
}
/** L18. */
export interface AutomationServices {
  automations?: Partial<Service<'automations'>>;
  routines?: Partial<Service<'routines'>>;
  eventSubscriptions?: Partial<Service<'eventSubscriptions'>>;
  bridge?: Partial<Service<'bridge'>>;
}
/** L19, and the L25 procedures of M7. */
export interface TeamServices {
  channels?: Partial<Service<'channels'>>;
  workers?: Partial<Service<'workers'>>;
  notifications?: Partial<Service<'notifications'>>;
  search?: Partial<Pick<Service<'search'>, 'inConversation' | 'home'>>;
}
/** L21 reports and the M8 procedures of L22. */
export interface ReportServices {
  reports?: Partial<Service<'reports'>>;
  usage?: Partial<Pick<Service<'usage'>, 'agentStats' | 'costOf' | 'setAlertRule'>>;
  status?: Partial<Pick<Service<'status'>, 'syncNow' | 'openPort' | 'processes'>>;
}
type HostsIn = KodaInputs['hosts'];
type HostsOut = KodaOutputs['hosts'];
/** L24b. */
export interface HostServices {
  hosts?: Partial<Omit<Methods<HostsIn, HostsOut>, 'forwards'>> & {
    forwards?: Partial<Methods<HostsIn['forwards'], HostsOut['forwards']>>;
  };
  code?: Partial<Pick<Service<'code'>, 'cloneOnHost'>>;
}
type RemoteIn = KodaInputs['remote'];
type RemoteOut = KodaOutputs['remote'];
type RemoteGroup<G extends keyof RemoteIn & keyof RemoteOut> = Partial<
  Methods<RemoteIn[G], RemoteOut[G]>
>;
/** L24. */
export type RemoteService = Partial<
  Omit<Methods<RemoteIn, RemoteOut>, 'pairing' | 'devices' | 'push'>
> & {
  pairing?: RemoteGroup<'pairing'>;
  devices?: RemoteGroup<'devices'>;
  push?: RemoteGroup<'push'>;
};
type ComputerIn = KodaInputs['computer'];
type ComputerOut = KodaOutputs['computer'];
/** One group of `computer.*`, such as `computer.takeover.*`. */
type ComputerGroup<G extends keyof ComputerIn & keyof ComputerOut> = Partial<
  Methods<ComputerIn[G], ComputerOut[G]>
>;
/** L23. */
export interface ComputerServices {
  computer?: Partial<
    Pick<Methods<ComputerIn, ComputerOut>, 'status' | 'live' | 'stop' | 'resume'>
  > & {
    sessions?: ComputerGroup<'sessions'>;
    takeover?: ComputerGroup<'takeover'>;
    permissions?: ComputerGroup<'permissions'>;
    browser?: ComputerGroup<'browser'>;
  };
  browser?: {
    profiles?: Partial<
      Methods<KodaInputs['browser']['profiles'], KodaOutputs['browser']['profiles']>
    >;
  };
}
/** L27 §3 and L29 §3. */
export interface ReleaseServices {
  updates?: Partial<Service<'updates'>>;
  diagnostics?: Partial<Service<'diagnostics'>>;
  app?: Partial<
    Pick<
      Service<'app'>,
      'exportDiagnostics' | 'crashUploadStatus' | 'previewCrashEnvelope' | 'prepareRemoval'
    >
  >;
}
