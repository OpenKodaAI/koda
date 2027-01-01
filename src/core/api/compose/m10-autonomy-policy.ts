import { AgentPermissionsSchema } from '@koda/contracts/entities/agent-parts';
import type { PolicySnapshotV1 } from '@koda/contracts/link/policy';
import type { IntegrationGrants } from '../../agents';
import { canonicalJson } from '../../kernel';
import type { CoveredSigning } from './covered';
import { addedDenyEntries } from './guardrails';
import type { M3Area } from './m3';
import { acksOn } from './m10-bundle-logins';
import { unsandboxedOn } from './m10-bundle-policy';
import type { Kernel } from './types';

/**
 * The policy that a host holds while it is alone (L09 §5.20, L24b §5.33). It is read through the
 * check of the signatures, like the part that travels with one run, and it names only the agents
 * whose automations are on that host.
 */
export function policySnapshots(
  k: Kernel,
  {
    m3,
    signing,
    grantsOf,
  }: {
    m3: M3Area;
    signing: Pick<CoveredSigning, 'effective'>;
    grantsOf: Pick<IntegrationGrants, 'list'>;
  },
) {
  const { policy } = m3.guardrails;
  const denied = addedDenyEntries(k);
  const profile = k.db.conn.prepare('select browser_profile from agents where id = ?').pluck();

  function permissions(hostId: string, agentId: string) {
    const row = signing.effective('agents', agentId);
    // Without a row that holds, the agent is not in the snapshot, and the host starts nothing.
    if (!row) return undefined;
    const may = (column: string) => row[column] === 1;
    return AgentPermissionsSchema.safeParse({
      ...{ mode: row['perm_mode'], browserProfile: profile.get(agentId) },
      audience: row['perm_audience'],
      ...{ canSendMessages: may('perm_send'), canSpendMoney: may('perm_spend') },
      ...{ canDeleteFiles: may('perm_delete'), canPublish: may('perm_publish') },
      externalMemory: row['external_memory'],
      externalKnowledge: may('external_knowledge'),
      externalRuntimeAcks: acksOn(hostId, row['external_runtime_acks']),
    }).data;
  }
  /** A rule or a place that two agents share is sent once. */
  const once = <T>(lists: T[][]) => [
    ...new Map(lists.flat().map((one) => [canonicalJson(one), one])).values(),
  ];

  return (hostId: string, agentIds: readonly string[], at: number): PolicySnapshotV1 => {
    const agents = agentIds.flatMap((agentId) => {
      const known = permissions(hostId, agentId);
      if (!known) return [];
      const grants = grantsOf.list(agentId).filter(({ access }) => access !== 'off');
      return [{ agentId: agentId as `agt_${string}`, permissions: known, grants }];
    });
    return {
      ...{ v: 1, at, killSwitch: m3.safety.killSwitch.isEngaged() },
      rules: once(agents.map(({ agentId }) => policy.rules.snapshot(agentId))),
      limits: m3.safety.limits.get(),
      egress: once(agents.map(({ agentId }) => policy.egress.snapshot(agentId, null))),
      denylistExtra: denied(),
      ...unsandboxedOn(m3, hostId),
      agents,
    };
  };
}
