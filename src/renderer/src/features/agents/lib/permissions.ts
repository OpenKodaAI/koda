import type { AgentPermissions, PermissionMode } from '@/domain';

/** From "only looks" to "works alone": the order of the scale. */
export const permissionModes: PermissionMode[] = ['plan', 'ask', 'auto-edit', 'full-access'];

export const permissionSwitches = [
  'canSendMessages',
  'canSpendMoney',
  'canDeleteFiles',
  'canPublish',
] as const satisfies readonly (keyof AgentPermissions)[];

export const audiences: AgentPermissions['audience'][] = ['only-me', 'workspace', 'anyone'];
