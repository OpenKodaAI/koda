import type { IntegrationAccessRows, IntegrationPolicyService } from '../ports';
import { agentGrants } from './agents';
import { credentialCommands } from './credential';
import { grantCommands } from './grants';
import type { IntegrationPolicyDeps } from './ports';
import { routing } from './routing';
import { scopeCommands } from './scopes';

export type { IntegrationPolicyDeps, PolicyTool, IntegrationClassification } from './ports';

export function createIntegrationPolicy(deps: IntegrationPolicyDeps) {
  const grants = grantCommands(deps);
  const scopes = scopeCommands(deps);
  const policy = {
    ...grants,
    ...scopes,
    ...credentialCommands(deps),
    ...routing({ ...deps, grant: grants.grant, scopeEnabled: scopes.scopeEnabled }),
    agentGrants: agentGrants(deps),
  };
  return policy satisfies IntegrationPolicyService & IntegrationAccessRows;
}
