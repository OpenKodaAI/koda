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

function named(text: string, find: (handle: string) => RunAgent | undefined): RunAgent | undefined {
  const line = text.slice(0, REACH + 1);
  for (let end = Math.min(line.length, REACH); end > 0; end -= 1) {
    const next = line[end];
    if (next !== undefined && WORD.test(next)) continue;
    const candidate = line.slice(0, end);
    if (/\s$/u.test(candidate) || /[\n\r]/u.test(candidate)) continue;
    const agent = find(agentNameKey(candidate));
    if (agent) return agent;
  }
  return undefined;
}

export function parseMentions(
  text: string,
  find: (handle: string) => RunAgent | undefined,
): Mentions {
  const agents: RunAgent[] = [];
  let everyone = false;
  for (let at = text.indexOf('@'); at !== -1; at = text.indexOf('@', at + 1)) {
    const before = text[at - 1];
    if (before !== undefined && WORD.test(before)) continue;
    const rest = text.slice(at + 1, at + REACH + 3);
    const agent = named(rest, find);
    if (agent) {
      if (!agents.some((a) => a.id === agent.id)) agents.push(agent);
    } else if (EVERYONE.test(rest)) everyone = true;
  }
  return { agents, everyone };
}
