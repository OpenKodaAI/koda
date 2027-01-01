import type { createGuardrailsPolicy } from '../../guardrails';
type PolicyDeps = Parameters<typeof createGuardrailsPolicy>[0];
export function testPolicyDefaults(): Pick<PolicyDeps, 'covered' | 'env'> {
  return {
    // M stand-in: the vault is unlocked and every MAC verifies (M's own suite covers signing).
    covered: {
      unlocked: () => true,
      prepare: () => Promise.resolve({}),
      sign: () => 'mac-test',
      verify: () => true,
      apply: () => undefined,
      revoke: () => undefined,
    },
    env: {
      killEngaged: () => false,
      sandbox: () => ({
        required: true,
        active: true,
        allowUnsandboxed: false,
        acknowledged: false,
      }),
      integrityCapped: () => false,
      storageFull: () => false,
    },
  };
}
