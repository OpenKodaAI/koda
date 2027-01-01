import { isPullQuery } from '@/services';

/** Result groups, in the order the palette shows them. */
export const GROUPS = [
  'agents',
  'conversations',
  'tasks',
  'automations',
  'artifacts',
  'projects',
  'commands',
  'settings',
] as const;

export type GroupId = (typeof GROUPS)[number];

/** A scope narrows results: any group, or `channels` (conversations that are channels). */
export type Scope = GroupId | 'channels';

/** Typed prefixes that switch scope. */
export const SCOPE_PREFIXES: Record<string, Scope> = {
  '@': 'agents',
  '#': 'channels',
  '>': 'commands',
  '/': 'settings',
};

export interface ParsedQuery {
  scope: Scope | null;
  query: string;
}

/**
 * Reads a scope prefix off the raw input. An existing scope wins over prefixes, so typing "/" while
 * scoped to agents just searches for "/".
 */
export function parseScope(input: string, current: Scope | null = null): ParsedQuery {
  if (current) return { scope: current, query: input };
  // Keep a lone hash editable while the next keystroke disambiguates channels from pull numbers.
  if (input === '#' || isPullQuery(input)) return { scope: null, query: input };
  const prefix = input.charAt(0);
  const scope = SCOPE_PREFIXES[prefix];
  if (scope) return { scope, query: input.slice(1).trimStart() };
  return { scope: null, query: input };
}

/** The group a scope draws from. */
export function scopeGroup(scope: Scope): GroupId {
  return scope === 'channels' ? 'conversations' : scope;
}

/** The prefix that selects a scope, if it has one. */
export function scopePrefix(scope: Scope): string | undefined {
  return Object.entries(SCOPE_PREFIXES).find(([, value]) => value === scope)?.[0];
}
