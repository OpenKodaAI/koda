import { AGENT_LIMITS, agentNameKey } from '@koda/contracts/entities/agent';
import type { RunAgent } from '../runs/ports';

/**
 * `@Name` tokens (L19 §5.1). A name can hold spaces, so every word boundary after the `@` is tried,
 * the longest first. A name nobody active has is plain text.
 */

const WORD = /[\p{L}\p{N}_]/u;
const EVERYONE = /^everyone(?![\p{L}\p{N}_])/iu;
/** A name in its decomposed form is longer than the limit counts. */
const REACH = AGENT_LIMITS.nameMax * 2;

export interface Mentions {
  agents: RunAgent[];
  everyone: boolean;
}

type Find<T> = (key: string) => T | undefined;

/** What the text starts with, of the things that `find` knows by the key of their name. */
function named<T>(text: string, find: Find<T>, reach: number): T | undefined {
  const line = text.slice(0, reach + 1);
  for (let end = Math.min(line.length, reach); end > 0; end -= 1) {
    const next = line[end];
    if (next !== undefined && WORD.test(next)) continue;
    const candidate = line.slice(0, end);
    if (/\s$/u.test(candidate) || /[\n\r]/u.test(candidate)) continue;
    const found = find(agentNameKey(candidate));
    if (found) return found;
  }
  return undefined;
}

/** The text after each `@` that starts a word. */
function* marked(text: string): Generator<string> {
  for (let at = text.indexOf('@'); at !== -1; at = text.indexOf('@', at + 1)) {
    const before = text[at - 1];
    if (before === undefined || !WORD.test(before)) yield text.slice(at + 1);
  }
}

/**
 * The other things that a text names with `@` (L19 §5.1.2), in their order and each once. A name
 * that an agent has is the agent.
 */
export function namedThings<T extends { name: string }>(
  text: string,
  isAgent: (key: string) => boolean,
  find: Find<T>,
  reach: number,
): T[] {
  const found = new Set<T>();
  for (const rest of marked(text)) {
    if (named(rest, (key) => isAgent(key) || undefined, REACH)) continue;
    const thing = named(rest, find, reach);
    if (thing) found.add(thing);
  }
  return [...found];
}

export function parseMentions(
  text: string,
  find: (handle: string) => RunAgent | undefined,
): Mentions {
  const agents: RunAgent[] = [];
  let everyone = false;
  for (const rest of marked(text)) {
    const agent = named(rest, find, REACH);
    if (agent) {
      if (!agents.some((a) => a.id === agent.id)) agents.push(agent);
    } else if (EVERYONE.test(rest)) everyone = true;
  }
  return { agents, everyone };
}
