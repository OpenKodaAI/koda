import { CodeXml, MessageSquare, Type, Zap, type LucideIcon } from 'lucide-react';
import type { DefaultRole } from '../store';

/** The mark of each kind of work. */
export const roleIcons: Record<DefaultRole, LucideIcon> = {
  chat: MessageSquare,
  coding: CodeXml,
  fast: Zap,
  title: Type,
};

export const defaultRoles: DefaultRole[] = ['chat', 'coding', 'fast', 'title'];
