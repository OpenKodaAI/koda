import type {
  AcpAgent,
  FullAccessRow,
  InstallKind,
  RuntimeEntry,
} from '@koda/contracts/entities/runtime-access';
import {
  AGENT_CLI_KINDS,
  agentCli,
  agentCliOf,
  isAgentCli,
} from '@koda/contracts/providers/brands';
import records from '../../../../../../resources/runtimes.json';
import type { MockProviders } from '../providers-state';
import type { MockContext } from '../handlers/types';
import { fail, fixtureId } from '../kernel';
import { statusOf } from '../hosts/state';

export const HERE = 'hst_local';

interface Program {
  disclosureVersion: number;
  oneShot: boolean;
  binary: string | null;
  /** What the demo finds: the newest version that was tested. */
  version: string | null;
  installer: string | null;
  /** The modes of Koda that the program can be held to (L05 §5.7). Undefined when it has no table. */
  modes: readonly string[] | undefined;
}
/** The record of a program as the Core reads it (L05 §5.3), so that the demo offers the same. */
export function program(kind: InstallKind): Program {
  const entry: (typeof records)[keyof typeof records] = records[isAgentCli(kind) ? kind : 'acp'];
  const { disclosureVersion, oneShot, binary, maxTestedVersion: version, installCommand } = entry;
  const session = 'session' in entry ? entry.session : undefined;
  return {
    disclosureVersion,
    oneShot,
    binary,
    version,
    installer: 'darwin' in installCommand ? installCommand.darwin : null,
    modes: session && 'modes' in session ? Object.keys(session.modes) : undefined,
  };
}
export const builtins = AGENT_CLI_KINDS;
/** The programs on the computer of the demo. Its installer brings another one. */
const PRESENT: readonly InstallKind[] = ['claude-cli', 'codex', 'copilot', 'grok'];

/** The computer that a command is about. One that is away answers nothing. */
export function reached({ state }: Pick<MockContext, 'state'>, hostId: string = HERE) {
  if (hostId === HERE) return HERE;
  const host = state.hosts.findTarget(hostId);
  if (!host || statusOf(host) !== 'online') return fail('host.offline');
  return host.id;
}

interface Found {
  supported: boolean;
  version: string | null;
}

export class MockRuntimes {
  readonly agents = new Map<string, AcpAgent>();
  readonly accepted = new Set<string>();
  readonly coverage = new Map<string, FullAccessRow[]>();
  /** The programs of this computer that a search finds. */
  readonly present = new Set(PRESENT);
  private readonly computers = new Map<string, Map<InstallKind, Found>>();
  /** What was found on this computer. */
  readonly detected = this.on(HERE);
  constructor(providers: MockProviders, settings: Map<string, unknown>) {
    const { version } = program('claude-cli');
    this.on(fixtureId('hst', 'mac-mini')).set('claude-cli', { version, supported: true });
    for (const c of providers.credentials) {
      if (c.kind !== 'cli') continue;
      const kind = agentCliOf(providers.connection(c.connectionId).brand);
      if (!kind) continue;
      c.login = { kind, isolated: false };
      const { flag } = agentCli(kind);
      this.accepted.add(flag);
      this.detected.set(kind, { version: program(kind).version, supported: true });
      settings.set(flag, true);
    }
  }
  on(hostId: string): Map<InstallKind, Found> {
    const known = this.computers.get(hostId) ?? new Map<InstallKind, Found>();
    this.computers.set(hostId, known);
    return known;
  }
  kinds(): InstallKind[] {
    return [...builtins, ...Array.from(this.agents.values(), (a) => `acp:${a.id}` as const)];
  }
  custom(kind: InstallKind) {
    if (isAgentCli(kind)) return;
    return this.agents.get(kind.slice(4)) ?? fail('provider.not_found');
  }
}
export function googlePeer(peer: {
  name: string;
  command: string;
  args: string[];
  registryId?: string;
}) {
  return /gemini|google|antigravity/i.test(
    [peer.name, peer.command, peer.registryId, ...peer.args].join(' '),
  );
}
export function supportsCompact(runtime?: string) {
  return runtime === 'codex' || runtime === 'claude-cli';
}
export function entry(
  ctx: MockContext,
  kind: InstallKind,
  hostId: RuntimeEntry['hostId'] = HERE,
): RuntimeEntry {
  const { runtimes, providers } = ctx.state;
  const detected = runtimes.on(hostId).get(kind);
  const { flag } = agentCli(kind);
  const disclosureAccepted = runtimes.accepted.has(flag);
  const credentials = providers.credentials
    .filter(({ login }) => login?.kind === kind && (login.hostId ?? HERE) === hostId)
    .map(({ id, label, status }) => ({ id, label, status, hostId }));
  return {
    kind,
    hostId,
    installed: !!detected,
    version: detected?.version ?? null,
    supported: detected?.supported === true,
    flagEnabled: disclosureAccepted && ctx.state.setting(flag) === true,
    disclosureAccepted,
    credentials,
  };
}
type LoginObservation = RuntimeEntry['credentials'][number] & {
  isolated?: boolean;
  sameAccountAsSystem?: boolean;
};
type RuntimeObservation = Omit<RuntimeEntry, 'credentials'> & {
  disclosureVersion: number;
  acpAgent?: AcpAgent;
  installable: boolean;
  loginAvailable: boolean;
  oneShot: boolean;
  credentials: LoginObservation[];
};
export function withRuntimeDetails(
  state: MockContext['state'],
  row: RuntimeEntry,
): RuntimeObservation {
  const { disclosureVersion, installer, binary, oneShot } = program(row.kind);
  const here = row.hostId === HERE;
  const acpAgent = here ? state.runtimes.custom(row.kind) : undefined;
  const logins = new Map(
    state.providers.credentials
      .filter(({ id }) => row.credentials.some((own) => own.id === id))
      .map((c) => [c.id, c.login]),
  );
  const system = row.credentials.find(
    (c) => c.status === 'ok' && logins.get(c.id)?.isolated === false,
  );
  const account = system && logins.get(system.id)?.observedAccount;
  return {
    ...row,
    disclosureVersion,
    oneShot,
    ...(acpAgent && { acpAgent: structuredClone(acpAgent) }),
    installable: !!installer,
    loginAvailable: !!binary,
    credentials: row.credentials.map((c) => {
      const login = logins.get(c.id);
      if (!login) return c;
      const same =
        login.isolated && c.status === 'ok' && account && account === login.observedAccount;
      return { ...c, isolated: login.isolated, ...(same && { sameAccountAsSystem: true }) };
    }),
  };
}
export function ensure(ctx: MockContext, kind: InstallKind, hostId?: string) {
  const view = entry(ctx, kind, reached(ctx, hostId));
  if (!view.flagEnabled) fail('runtime.disclosure_required');
  if (!view.installed) fail('runtime.not_executable');
  if (!view.supported) fail('runtime.version_unsupported');
  const agent = ctx.state.runtimes.custom(kind);
  if (agent && !agent.trusted) fail('runtime.blocked_by_policy');
  return agent;
}
