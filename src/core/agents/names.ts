import { AGENT_LIMITS, agentNameKey } from '@koda/contracts/entities/agent';

/** Name helpers: unique names with a suffix (§5.3, §5.8, §5.10) and folder slugs (§5.2). */

/**
 * The first of `base`, `base<sep>2`, `base<sep>3`… whose key is not in `taken`, cut so the whole
 * name stays within `max` characters. `first` is the suffix of the first try (`' copy'` for a
 * duplicate, `''` otherwise).
 */
export function uniqueName(
  base: string,
  taken: Iterable<string>,
  options: { max?: number; first?: string } = {},
): string {
  const max = options.max ?? AGENT_LIMITS.nameMax;
  const first = options.first ?? '';
  const keys = new Set([...taken].map(agentNameKey));
  const fit = (suffix: string) => `${base.slice(0, max - suffix.length).trimEnd()}${suffix}`;
  let candidate = fit(first);
  for (let n = 2; keys.has(agentNameKey(candidate)); n += 1) candidate = fit(`${first} ${n}`);
  return candidate;
}

/** Folder slug of a name: accents folded, lower-case, `[a-z0-9-]` (`Data Bot` → `data-bot`). */
export function slugOf(name: string): string {
  const slug = name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/g, '');
  return slug || 'agent';
}

/** `<seed>-<base36 now>` truncated to 64 (§5.3), kept within the seed alphabet. */
export function freshSeed(seed: string, now: number): string {
  return `${seed}-${now.toString(36)}`.slice(0, AGENT_LIMITS.mascotSeedMax).replace(/-+$/g, '');
}
