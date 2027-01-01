import type { createIntegrationPolicy } from '../../integrations';
import type { SkillsDeps } from '../../skills';

type RequiredPolicy = Pick<
  ReturnType<typeof createIntegrationPolicy>,
  'agentGrants' | 'grant' | 'connected'
>;

export function requiredIntegrations(policy?: RequiredPolicy): SkillsDeps['required'] {
  return (agentId, id) => {
    if (!agentId || !policy?.agentGrants.isKnownIntegration?.(id))
      return { granted: false, connected: false };
    const grant = policy.grant(id, agentId);
    return {
      granted: grant !== undefined && grant.access !== 'off',
      connected: policy.connected(id, agentId),
    };
  };
}
