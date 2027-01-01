import type { GuardrailRule } from '@koda/contracts/entities/guardrails';
import type { MockState } from './state';

/**
 * Two rules for the demo workspace: one that works, and one that a phone made and that waits for
 * this computer (L09 §5.7). The simulator has no paired device that could make the second.
 */
export function seedPolicy(state: MockState): void {
  const agent = state.agents[0];
  if (!agent) return;
  const base = {
    automationId: null,
    toolName: null,
    enabled: true,
    createdAt: new Date(state.kernel.startedAt).toISOString(),
  } as const;
  const rules: GuardrailRule[] = [
    {
      ...base,
      id: 'rul_00000000000000000000000001',
      agentId: agent.id,
      effect: 'allow',
      matcher: { kind: 'command', program: 'npm', args: ['run', 'build'], rest: 'none' },
      appliesUnattended: false,
      status: 'pending_confirmation',
      source: 'approval',
      matchCount: 0,
      lastMatchedAt: null,
      preview: {
        key: 'guardrails.rule.preview.command',
        params: { program: 'npm', args: 'run build', rest: 'none' },
      },
    },
    {
      ...base,
      id: 'rul_00000000000000000000000002',
      agentId: null,
      effect: 'allow',
      matcher: { kind: 'command', program: 'npm', args: ['test'], rest: 'any' },
      appliesUnattended: true,
      status: 'active',
      source: 'settings',
      matchCount: 12,
      lastMatchedAt: base.createdAt,
      preview: {
        key: 'guardrails.rule.preview.command',
        params: { program: 'npm', args: 'test', rest: 'any' },
      },
    },
  ];
  for (const rule of rules) state.policy.rules.set(rule.id, rule);
}
