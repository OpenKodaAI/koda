import type { HostRefusal } from '@koda/contracts/entities/automations';
import { KodaError } from '../../kernel';
import type { AutomationRow } from '../automations';
import type { HostFacts, HostWorkDeps, Install } from './ports';

/** Which automations a host can fire (L18 §5.13.1), asked in the order of that table. */

export const notInstallable = (reason: HostRefusal): KodaError =>
  new KodaError('automation.not_installable', { params: { reason } });

/** The first of them that it does not meet. */
export async function refusalOf(
  deps: Pick<HostWorkDeps, 'seam' | 'agents' | 'accountOnHosts' | 'intake'>,
  row: AutomationRow,
  host: HostFacts,
): Promise<HostRefusal | undefined> {
  const { seam } = deps;
  if (row.trigger_kind === 'event' && row.event_source === 'koda') return 'desktop_events';
  const agentId = row.agent_id;
  if (agentId === null || !seam.hasRuntime(host.id, agentId)) return 'runtime_unavailable';
  if (!seam.reachesModel(host.id, { agentId, modelId: row.model_id }))
    return 'provider_unreachable';
  const watched = row.trigger_kind === 'event' ? deps.intake.watchedBy(row.id) : [];
  if (
    watched.some(
      ({ source, accountId }) => !deps.accountOnHosts({ source, accountId, hostId: host.id }),
    ) ||
    deps.agents.keptAccounts(agentId, host.id).length > 0
  )
    return 'integration_not_allowed_on_host';
  if (row.precheck_cwd !== null && !(await seam.hasPath(host.id, row.precheck_cwd)))
    return 'precheck_path';
  return row.enabled === 0 ? 'not_confirmed' : undefined;
}

/** What only another install can stand in the way of. */
export function occupied(
  before: Install | undefined,
  hostId: string,
): 'installed_elsewhere' | 'removal_owed' | undefined {
  if (before && before.desired !== 'removed')
    return before.hostId === hostId ? undefined : 'installed_elsewhere';
  // The other side may still fire, and nobody knows yet how far it came.
  return before?.controlOwed ? 'removal_owed' : undefined;
}
