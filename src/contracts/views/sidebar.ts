import type { ID } from './common';

/** What a row in a sidebar section points at. */
export type SidebarItemRef =
  | { kind: 'conversation'; conversationId: ID }
  | { kind: 'agent'; agentId: ID }
  | { kind: 'repo'; repoId: ID };

/** A named, collapsible, user-orderable group in the sidebar. */
export interface SidebarSection {
  id: ID;
  name: string;
  /** Built-in sections cannot be renamed or deleted. */
  kind: 'agents' | 'channels' | 'projects' | 'custom';
  collapsed: boolean;
  items: SidebarItemRef[];
}
