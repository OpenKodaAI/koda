import type { PolicySnapshotV1 } from '@koda/contracts/link/policy';
import type { RunBundleV1, RunTemplateV1 } from '@koda/contracts/link/run-bundle';
import { minMode } from '../../guardrails';
import type { BundleRun } from './ports';

/**
 * A template under the policy that the host holds (L09 §5.20, L24b §5.33.2). The template says what
 * the automation does, the policy what it may do, and the policy is the newer of the two. Undefined
 * when the policy does not know the agent: then nobody allowed it anything.
 */
export function underPolicy(
  template: RunTemplateV1,
  { run, session }: BundleRun,
  policy: PolicySnapshotV1,
): RunBundleV1 | undefined {
  const agent = policy.agents.find(({ agentId }) => agentId === template.agent.id);
  if (!agent) return undefined;
  const { permissions } = agent;
  const granted = new Map(agent.grants.map((grant) => [grant.integrationId, grant]));
  // The desktop names a project of its own in the policy, and the template the one of this host.
  const ofProject = template.guardrails.egress.filter(({ scope }) => scope === 'repo');
  return {
    ...template,
    ...{ run, session },
    agent: {
      ...template.agent,
      permissionMode: minMode(template.agent.permissionMode, permissions.mode),
    },
    tools: {
      ...template.tools,
      grants: template.tools.grants.flatMap(({ integrationId }) => {
        const grant = granted.get(integrationId);
        return grant ? [grant] : [];
      }),
    },
    guardrails: {
      rules: policy.rules.filter(({ agentId }) => agentId === null || agentId === agent.agentId),
      limits: policy.limits,
      egress: [...policy.egress.filter(({ scope }) => scope !== 'repo'), ...ofProject],
      denylistExtra: policy.denylistExtra,
      ...(policy.unsandboxed ? { unsandboxed: policy.unsandboxed } : {}),
      permissions,
      taint: { state: 'clean', sources: [] },
    },
  };
}
