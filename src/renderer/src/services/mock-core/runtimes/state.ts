import type {
  AcpAgent,
  FullAccessRow,
  InstallKind,
  RuntimeEntry,
} from '@koda/contracts/entities/runtime-access';
import type { ProviderBrand } from '@koda/contracts/entities/provider';
import type { MockProviders } from '../providers-state';
import type { MockContext } from '../handlers/types';
import { fail, fixtureId } from '../kernel';
import { statusOf } from '../hosts/state';

export const HERE = 'hst_local';

const defaults = { disclosureVersion: 1, oneShot: false } as const;
export const registry = {
  'claude-cli': {
    ...defaults,
    brand: 'anthropic',
    flag: 'runtimes.claudeCli',
    version: '2.1.351',
    binary: 'claude',
    installer: 'npm install -g @anthropic-ai/claude-code',
  },
  codex: {
    ...defaults,
    brand: 'openai',
    flag: 'runtimes.codex',
    version: '0.178.0',
    binary: 'codex',
    installer: 'npm install -g @openai/codex',
  },
  copilot: {
    ...defaults,
    brand: 'copilot',
    flag: 'runtimes.copilot',
    version: '1.0.128',
    binary: 'copilot',
    installer: 'npm install -g @github/copilot',
  },
  grok: {
    ...defaults,
    brand: 'xai',
    flag: 'runtimes.grokBuild',
    version: null,
    binary: 'grok',
    installer: null,
  },
  acp: {
    ...defaults,
    brand: 'acp',
    flag: 'runtimes.acpGeneric',
    version: null,
    binary: null,
    installer: null,
  },
} as const;
type Family = keyof typeof registry;
export const builtins = ['claude-cli', 'codex', 'copilot', 'grok'] as const;
export function family(kind: InstallKind): Family {
  switch (kind) {
    case 'codex':
    case 'copilot':
    case 'claude-cli':
    case 'grok':
      return kind;
    default:
      return 'acp';
  }
}
export function runtime(kind: InstallKind) {
  const key = family(kind);
  return key === 'grok' ? 'acp' : key;
}
export function forBrand(brand: ProviderBrand) {
  return builtins.find((k) => registry[k].brand === brand);
}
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
  private readonly computers = new Map<string, Map<InstallKind, Found>>();
  /** What was found on this computer. */
  readonly detected = this.on(HERE);
  constructor(providers: MockProviders, settings: Map<string, unknown>) {
    const { version } = registry['claude-cli'];
    this.on(fixtureId('hst', 'mac-mini')).set('claude-cli', { version, supported: true });
    for (const c of providers.credentials) {
      if (c.kind !== 'cli') continue;
      const kind = forBrand(providers.connection(c.connectionId).brand);
      if (!kind) continue;
      c.login = { kind, isolated: false };
      const { flag, version } = registry[kind];
      this.accepted.add(flag);
      this.detected.set(kind, { version, supported: true });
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
    if (family(kind) !== 'acp') return;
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
  const { flag } = registry[family(kind)];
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
  const { disclosureVersion, installer, binary, oneShot } = registry[family(row.kind)];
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
