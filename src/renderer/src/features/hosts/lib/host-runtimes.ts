import type { HostDetailView } from '@/services';

type Kind = HostDetailView['offeredRuntimes'][number]['kind'];
type Host = Pick<HostDetailView, 'capabilities' | 'managedRuntimes' | 'offeredRuntimes'>;

export interface HostRuntime {
  kind: Kind;
  /** Whose runtime MCP servers get: the one of the host, the one of Koda, or none. */
  from: 'host' | 'koda' | 'none';
  version?: string;
  /** What a person can say yes to. Later versions of the same major come by themselves. */
  offered?: HostDetailView['offeredRuntimes'][number];
}

const numbers = (version: string) => /(\d+)\.(\d+)/.exec(version)?.slice(1).map(Number) ?? [0, 0];

/** The oldest that a server is started with (L24b §5.34). */
function fits(kind: Kind, version: string): boolean {
  const [major = 0, minor = 0] = numbers(version);
  return kind === 'node' ? major >= 20 : major > 0 || minor >= 4;
}

/** What MCP servers of packages find on a host. Empty where Koda has nothing to offer. */
export function runtimesOf(host: Host): HostRuntime[] {
  return host.offeredRuntimes.map((offered) => {
    const { kind } = offered;
    const own = host.capabilities?.[kind];
    const managed = host.managedRuntimes.find((one) => one.kind === kind);
    if (own && fits(kind, own)) return { kind, from: 'host', version: own };
    if (!managed) return { kind, from: 'none', ...(own ? { version: own } : {}), offered };
    const sameMajor = numbers(managed.version)[0] === numbers(offered.version)[0];
    const next = sameMajor ? {} : { offered };
    return { kind, from: 'koda', version: managed.version, ...next };
  });
}
