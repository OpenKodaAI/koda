import type { Agent as CoreAgent, AgentPatch } from '@koda/contracts/entities/agent';

export interface AgentRuntimeView {
  credentialId?: CoreAgent['credentialId'];
  fallbackAllowCrossing?: boolean;
  externalMemory?: CoreAgent['permissions']['externalMemory'];
  externalKnowledge?: boolean;
  externalRuntimeAcks?: CoreAgent['permissions']['externalRuntimeAcks'];
}

export function agentRuntimeView({
  credentialId,
  fallbackAllowCrossing,
  permissions,
}: Pick<CoreAgent, 'credentialId' | 'fallbackAllowCrossing' | 'permissions'>): AgentRuntimeView {
  const { externalMemory, externalKnowledge, externalRuntimeAcks } = permissions;
  return {
    credentialId,
    fallbackAllowCrossing,
    externalMemory,
    externalKnowledge,
    externalRuntimeAcks,
  };
}

export function applyRuntimePatch(
  patch: AgentPatch,
  draft: AgentRuntimeView,
  has: (key: string) => boolean,
) {
  if (has('credentialId')) patch.credentialId = draft.credentialId;
  if (has('fallbackAllowCrossing')) patch.fallbackAllowCrossing = draft.fallbackAllowCrossing;
  if (has('externalRuntimeAcks')) patch.externalRuntimeAcks = draft.externalRuntimeAcks;
  if (has('externalMemory'))
    patch.permissions = { ...patch.permissions, externalMemory: draft.externalMemory };
  if (has('externalKnowledge'))
    patch.permissions = { ...patch.permissions, externalKnowledge: draft.externalKnowledge };
}
