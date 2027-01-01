import { Eye, Hand, PencilLine, ShieldAlert, type LucideIcon } from 'lucide-react';
import type { PermissionMode } from '@/domain';

/** One icon per permission mode, shared by the agent's settings and the chat composer. */
export const permissionModeIcons: Record<PermissionMode, LucideIcon> = {
  ask: Hand,
  'auto-edit': PencilLine,
  'full-access': ShieldAlert,
  plan: Eye,
};
