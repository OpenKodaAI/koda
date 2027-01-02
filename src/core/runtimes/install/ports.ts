import type { BridgeReason } from '../policy';
import type { RuntimeCapabilities } from '@koda/contracts/entities/runtime';
import type { InstallKind, RuntimeProbe } from '@koda/contracts/entities/runtime-access';
import type { EffortLevel } from '@koda/contracts/entities/common';
import type { ChangeFeed, Db, EventStore, SettingsRepository } from '../../db';
import type { Clock, DomainBus, IdGenerator } from '../../kernel';
import type { RowMac, PathGrants, SecretStore, SecretRedactor } from '../../secrets';
import type { ProcessSpawner } from '../../processes';
import type { SignInCallbacks, TerminalSessions } from '../../terminals';
import type { ExternalKind } from '../ports';
import type { Entry, registry } from './registry';
export interface InstallFacts {
  runtime: ExternalKind;
  installation: InstallKind;
  credentialId: string;
  connectionId: string;
  hostId: string | null;
  version: string | null;
  systemLogin: boolean;
  mediation: Entry['mediation'];
  sandboxed: boolean;
  bridge: boolean;
  /** Why there is no bridge. */
  unbridged: BridgeReason | null;
  reportsUsage: boolean;
  ackVersion: number;
  oneShot: boolean;
  effort: boolean;
  steer: boolean;
  revision: string;
}
export interface RuntimeModel {
  slug: string;
  /** How the program names the model, where that is not the slug. */
  name?: string;
  /** The levels that the program states for the model; `null` = it does not say (L04 §5.6). */
  efforts: EffortLevel[] | null;
  /** `null` = no level to choose, or the program does not say. */
  defaultEffort: EffortLevel | null;
}
export interface ProbeResult extends RuntimeProbe {
  resume?: boolean;
  terminalArgs?: string[];
  listing: RuntimeModel[];
}
export interface Command {
  timeoutMs?: number;
  runtimeEnvKeys?: readonly string[];
  /** The one program whose sign-in with Google its terms allow here (L05 §5.11). */
  googleSignIn?: true;
  argv: [string, ...string[]];
  env: Record<string, string>;
  cwd: string;
}
export interface Executable {
  /** The file that detection found and that the user recognises. */
  path: string;
  /** Changes when any file that takes part in the launch changes. */
  stamp: string;
  /** What to start when that file is an npm shim on Windows. */
  launch?: readonly [string, ...string[]];
}
export interface Scratch {
  dir: string;
  close(): void | Promise<void>;
}
export interface Machine {
  platform: string;
  env: Readonly<Record<string, string>>;
  shell: string;
  /** On a host this is what `look` found there last. */
  executable(command: string): Executable;
  /** Asks a host again where a program is. `host.offline` when it is away. */
  look?(command: string): Promise<void>;
  /** The path of the private folder of a login. A host makes the folder in `prepare`. */
  directory(id: string, runtime: ExternalKind, create: boolean): string;
  prepare?(id: string, runtime: ExternalKind): Promise<void>;
  /** A host that is away owes the removal until its next connection. */
  remove(id: string, runtime: ExternalKind): void | Promise<void>;
  scratch(id: string): Scratch | Promise<Scratch>;
  /** Why an agent CLI there cannot reach the bridge of this desktop, or null when it can. */
  unbridged?(): BridgeReason | null;
  run(command: Command): Promise<{ stdout: string; code: number }>;
  probe(runtime: ExternalKind, command: Command): Promise<ProbeResult>;
  quota?(cmd: Command): Promise<{ key: string; used: number; resetsAt: string | null }[]>;
  /** Revalidate connection and ownership before binding. Abort also cancels pending work. */
  forward?: SignInCallbacks['forward'];
}
export interface InstallDeps {
  discovery?: 'system' | 'path' | 'disabled';
  uuid: () => string;
  spawner: ProcessSpawner;
  db: Db;
  feed: ChangeFeed;
  events: EventStore;
  clock: Clock;
  ids: IdGenerator;
  bus: DomainBus;
  settings: Pick<SettingsRepository, 'get' | 'setIn'>;
  rowMac: RowMac;
  grants: PathGrants;
  secrets: SecretStore;
  redactor: SecretRedactor;
  terminals: Pick<TerminalSessions, 'spawnForSignIn'>;
  dataDir: string;
  /** Only in the Core of a host (L24b §2.7). */
  served?: {
    /** Where the isolated logins are. The desktop made them, as on a host without a Core. */
    logins: string;
    /** Where agents write. No program from there is a CLI. */
    writable: readonly string[];
  };
  workspaceFolder(): string;
  platform: string;
  env: Readonly<Record<string, string>>;
  shell: string;
  enforcement(
    facts: InstallFacts,
    agentId?: string,
    sessionId?: string,
  ): Pick<RuntimeCapabilities, 'enforcement' | 'fullAccess'>;
  agentCredential(agentId: string): string | null;
  sessionCredential?(
    agentId: string,
    sessionId: string,
  ): { id: string; hostId: string | null } | null;
  remote?(hostId: string): Machine;
  /** Stop the session processes of a login. `null` when it has none. */
  loginEnded?(credentialId: string, removed: boolean): Promise<void> | null;
  /** A login of a host was found signed in. The Core of that host may still wait for it. */
  loginFound?(hostId: string): void;
  signInNotice?(notice: {
    terminalId: string;
    code: 'runtime.sign_in_port_busy';
    params: { port: number; deviceCommand?: 'codex login --device-auth' };
  }): void;
  signInNoticeCleared?(notice: { terminalId: string; port: number }): void;
  notice?(
    key: 'runtime.blocked_by_policy' | 'provider.cli_signed_out',
    runtime: ExternalKind,
    credentialId: string | null,
  ): void;
  registry?: typeof registry;
}
