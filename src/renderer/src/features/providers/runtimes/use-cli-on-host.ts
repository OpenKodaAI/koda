import { useQuery, type HostDetailView } from '@/services';
import { active, protocol, signedIn, type Installation } from './installations';

type Limit = 'forwarding' | 'helper';

/**
 * Why a CLI there has no Koda tools (L05 §5.14.2). Koda on the host has a bridge of its own, so only
 * a host that is driven over SSH can be limited.
 */
export function limitOf(host: HostDetailView | undefined): Limit | undefined {
  const caps = host?.capabilities;
  if (!caps || host.mode === 'remote-core') return undefined;
  if (caps.windows?.cliHelper === false || caps.posix?.supervisor === 'sh') return 'helper';
  return caps.forwards.remoteTcp || caps.forwards.streamLocal ? undefined : 'forwarding';
}

/** The CLI of this agent as it is on one host. Undefined for an agent that needs none. */
export function useCliOnHost(agentId: `agt_${string}`, hostId: `hst_${string}`) {
  const { data: here } = useQuery('guardrails.enforcement', { agentId });
  const enabled = !!here && here.runtime !== 'native';
  const { data, refetch } = useQuery('runtimes.list', { hostId }, { enabled });
  const { data: host } = useQuery('hosts.get', { id: hostId }, { enabled });
  const rows: Installation[] =
    enabled && data
      ? data.filter((row) => row.hostId === hostId && protocol(row.kind) === here.runtime)
      : [];
  // Several ACP agents share one runtime. The one that can work there counts.
  const cli = rows.find((row) => signedIn(row).length > 0) ?? rows.find(active) ?? rows[0];
  return { cli, limit: limitOf(host), refetch: () => void refetch() };
}
