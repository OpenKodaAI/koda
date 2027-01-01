import type { BoardAgent } from './ports';

/** `task.commented` names at most this many agents. */
const MENTIONS_MAX = 100;

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The agents a comment names, once each, in order (L17 §5.11): whole names in any case, the
 * longest first, as the composer marks them.
 */
export function mentionedAgents(text: string, agents: readonly BoardAgent[]): string[] {
  if (agents.length === 0 || !text.includes('@')) return [];
  const byName = new Map(agents.map((agent) => [agent.name.toLowerCase(), agent.id]));
  const names = agents
    .map((agent) => agent.name)
    .sort((a, b) => b.length - a.length)
    .map(escape);
  const pattern = new RegExp(
    `(^|[^\\p{L}\\p{N}_@])@(${names.join('|')})(?![\\p{L}\\p{N}_])`,
    'giu',
  );
  const ids = [...text.matchAll(pattern)].flatMap(
    (match) => byName.get((match[2] ?? '').toLowerCase()) ?? [],
  );
  return [...new Set(ids)].slice(0, MENTIONS_MAX);
}
