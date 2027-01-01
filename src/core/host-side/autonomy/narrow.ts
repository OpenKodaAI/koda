import {
  AUDIENCES,
  EXTERNAL_MEMORY_LEVELS,
  TOOL_ACCESS_LEVELS,
} from '@koda/contracts/entities/agent-parts';
import type { PolicySnapshotV1 } from '@koda/contracts/link/policy';
import { minMode } from '../../guardrails';
import { canonicalJson } from '../../kernel';

/**
 * What two snapshots both allow (L09 §5.20). A snapshot that is older than the one here cannot take
 * its place, and what it forbids may still be meant. So the host keeps what is in both, until one
 * comes that is newer.
 */

type Agent = PolicySnapshotV1['agents'][number];

const lower = <T>(order: readonly T[], a: T, b: T) =>
  order[Math.min(order.indexOf(a), order.indexOf(b))] ?? a;
const same = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b);

function narrowAgent(a: Agent, b: Agent): Agent {
  const [p, q] = [a.permissions, b.permissions];
  const grants = new Map(b.grants.map((grant) => [grant.integrationId, grant]));
  return {
    agentId: a.agentId,
    permissions: {
      mode: minMode(p.mode, q.mode),
      canSendMessages: p.canSendMessages && q.canSendMessages,
      canSpendMoney: p.canSpendMoney && q.canSpendMoney,
      canDeleteFiles: p.canDeleteFiles && q.canDeleteFiles,
      canPublish: p.canPublish && q.canPublish,
      audience: lower(AUDIENCES, p.audience, q.audience),
      browserProfile: p.browserProfile === q.browserProfile ? p.browserProfile : 'own',
      externalMemory: lower(EXTERNAL_MEMORY_LEVELS, p.externalMemory, q.externalMemory),
      externalKnowledge: p.externalKnowledge && q.externalKnowledge,
      externalRuntimeAcks: p.externalRuntimeAcks.filter((ack) =>
        q.externalRuntimeAcks.some((other) => same(ack, other)),
      ),
    },
    grants: a.grants.flatMap((grant) => {
      const other = grants.get(grant.integrationId);
      return other
        ? {
            ...grant,
            access: lower(TOOL_ACCESS_LEVELS, grant.access, other.access),
            requiresApproval: grant.requiresApproval || other.requiresApproval,
          }
        : [];
    }),
  };
}

type Rule = PolicySnapshotV1['rules'][number];
/** The same rule, whatever it was used for since. */
const meaning = ({ matchCount: _count, lastMatchedAt: _at, preview: _preview, ...rule }: Rule) =>
  canonicalJson(rule);

function narrowRules(a: readonly Rule[], b: readonly Rule[]): Rule[] {
  const [here, there] = [new Set(a.map(meaning)), new Set(b.map(meaning))];
  const seen = new Set<string>();
  return [...a, ...b].filter((rule) => {
    const name = meaning(rule);
    // A rule that asks only narrows, so one side is enough. One that allows needs both.
    const kept = rule.effect === 'ask' || (here.has(name) && there.has(name));
    if (!kept || seen.has(rule.id)) return false;
    seen.add(rule.id);
    return true;
  });
}

/** A no counts from either side. A yes needs both, for as long as nobody knows which one is newer. */
function narrowUnsandboxed(
  { unsandboxed: a }: PolicySnapshotV1,
  { unsandboxed: b }: PolicySnapshotV1,
) {
  const no = [a, b].find((said) => said && !said.allowed);
  if (no) return { unsandboxed: no };
  return a && b
    ? { unsandboxed: { allowed: true, acknowledged: a.acknowledged && b.acknowledged } }
    : {};
}

export function narrower(a: PolicySnapshotV1, b: PolicySnapshotV1): PolicySnapshotV1 {
  const agents = new Map(b.agents.map((agent) => [agent.agentId, agent]));
  const limits = Object.fromEntries(
    Object.entries(a.limits).map(([key, value]) => [
      key,
      Math.min(value, b.limits[key as keyof typeof b.limits]),
    ]),
  ) as PolicySnapshotV1['limits'];
  const place = ({ host, scope, scopeId }: PolicySnapshotV1['egress'][number]) =>
    canonicalJson([host, scope, scopeId]);
  const open = new Map(b.egress.map((entry) => [place(entry), entry]));
  return {
    v: 1,
    at: Math.max(a.at, b.at),
    killSwitch: a.killSwitch || b.killSwitch,
    rules: narrowRules(a.rules, b.rules),
    limits,
    egress: a.egress.flatMap((entry) => {
      const other = open.get(place(entry));
      return other
        ? { ...entry, class: other.class === entry.class ? entry.class : 'fetch-only' }
        : [];
    }),
    denylistExtra: [...new Set([...a.denylistExtra, ...b.denylistExtra])],
    ...narrowUnsandboxed(a, b),
    agents: a.agents.flatMap((agent) => {
      const other = agents.get(agent.agentId);
      return other ? narrowAgent(agent, other) : [];
    }),
  };
}
