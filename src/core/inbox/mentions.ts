/** Who the person is for a text of an agent: their name, and the names that agents have. */
export interface Named {
  name: string;
  agents: readonly string[];
}

/** What stands for the person when the agent does not use their name. */
const YOU = ['you', 'você'];
const CODE = /```[\s\S]*?(?:```|$)|`[^`\n]*`/g;
const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Whether a text of an agent calls the person: `@you`, or `@` with their whole or first name, in
 * any case (L25 §5.2, R5678). A name that an agent has is that agent, and code calls nobody.
 */
export function mentionsUser(text: string, { name, agents }: Named): boolean {
  if (!text.includes('@')) return false;
  const taken = new Set(agents.map((agent) => agent.toLowerCase()));
  const own = [name, name.split(/\s+/, 1)[0] ?? '']
    .map((one) => one.trim())
    .filter((one) => one.length > 1 && !taken.has(one.toLowerCase()));
  const names = [...own, ...YOU].map(escape).join('|');
  // `@you/package` and `me@you.example` are addresses of something else.
  return new RegExp(
    `(^|[^\\p{L}\\p{N}_@./-])@(?:${names})(?![\\p{L}\\p{N}_/@-]|\\.[\\p{L}\\p{N}])`,
    'iu',
  ).test(text.replace(CODE, ' '));
}
