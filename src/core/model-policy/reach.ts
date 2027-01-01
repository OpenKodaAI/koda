import { splitModelId, type ModelDefaults } from '@koda/contracts/entities/model';
import type { UsageSource } from '@koda/contracts/entities/usage';
import type { AgentModelRef, AgentModelRefs, Hop, PolicyDirectory } from './ports';

/**
 * L04 §5.9 "Crossing a billing or provider boundary" and "Reachable models" (R57). A hop is
 * crossing when the target's connection differs from the current one, or when the current call
 * is on a `subscription` or `local` source and the target is billed (`api`). Anything the rule
 * cannot classify (an id that is not a model id, a credential whose source is unknown) counts as
 * crossing: the check fails closed.
 */

/** One end of a hop as connection and credential (null = the connection's default). */
export interface Endpoint {
  connectionId: string;
  credentialId: string | null;
}

const BILLED_FROM: ReadonlySet<UsageSource> = new Set(['subscription', 'local']);

function credentialOf(dir: PolicyDirectory | null, end: Endpoint): string | null {
  if (end.credentialId !== null) return end.credentialId;
  return dir?.connection(end.connectionId)?.defaultCredentialId ?? null;
}

function sourceOf(dir: PolicyDirectory | null, end: Endpoint, credentialId: string | null) {
  if (credentialId === null) return dir?.connection(end.connectionId)?.source ?? null;
  const credential = dir?.credential(credentialId);
  return credential && credential.connectionId === end.connectionId ? credential.source : null;
}

/** The crossing rule over two endpoints. */
export function endpointsCross(dir: PolicyDirectory | null, from: Endpoint, to: Endpoint): boolean {
  if (from.connectionId !== to.connectionId) return true;
  const fromCredential = credentialOf(dir, from);
  const toCredential = credentialOf(dir, to);
  if (fromCredential === toCredential) return false;
  const fromSource = sourceOf(dir, from, fromCredential);
  const toSource = sourceOf(dir, to, toCredential);
  if (fromSource === null || toSource === null) return true;
  return BILLED_FROM.has(fromSource) && toSource === 'api';
}

export function endpointOf(hop: Hop): Endpoint | undefined {
  const split = splitModelId(hop.modelId);
  return split
    ? { connectionId: split.connectionId, credentialId: hop.credentialId ?? null }
    : undefined;
}

/** `isCrossingHop` (L04 §3): the §5.9 rule over two model ids and their credentials. */
export function isCrossingHop(dir: PolicyDirectory | null, from: Hop, to: Hop): boolean {
  const a = endpointOf(from);
  const b = endpointOf(to);
  if (!a || !b) return true;
  return endpointsCross(dir, a, b);
}

/** The agent's pin applies to models on its own connection only. */
export function pinnedCredential(agent: AgentModelRef | undefined, modelId: string): string | null {
  const split = splitModelId(modelId);
  return agent && split && split.connectionId === agent.providerId ? agent.credentialId : null;
}

/**
 * `isReachable` (L04 §3, §5.9): `toModelId` is reachable from a run of `agentId` on `fromModelId`
 * when the hop is not crossing, or it is the agent's fallback carrying `allowCrossing`, or, for
 * an agent without a fallback (or no agent), the enabled workspace fallback carrying it. The
 * agent's pinned credential applies to its own connection.
 */
export function isReachable(
  deps: { dir: PolicyDirectory | null; agents: AgentModelRefs; defaults: () => ModelDefaults },
  fromModelId: string,
  toModelId: string,
  agentId: string | null,
): boolean {
  const agent = agentId === null ? undefined : deps.agents.get(agentId);
  const crossing = isCrossingHop(
    deps.dir,
    { modelId: fromModelId, credentialId: pinnedCredential(agent, fromModelId) },
    { modelId: toModelId, credentialId: pinnedCredential(agent, toModelId) },
  );
  if (!crossing) return true;
  if (agent?.fallbackModelId) {
    return agent.fallbackModelId === toModelId && agent.fallbackAllowCrossing;
  }
  const { fallback } = deps.defaults();
  return fallback.enabled && fallback.allowCrossing && fallback.modelId === toModelId;
}
