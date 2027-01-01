/** Name rules the mock shares with the Core (L10 §2 `name_key`, §5.3, §5.8, §5.10). */

export const AGENT_NAME_MAX = 32;
export const TEMPLATE_NAME_MAX = 48;

/** L10 §2 `name_key`: trimmed, accents folded, lower-case. */
export function nameKey(name: string): string {
  return name.trim().normalize('NFKD').replace(/\p{M}/gu, '').normalize('NFC').toLowerCase();
}

/**
 * The first of `base`, `base 2`, `base 3`… whose key is not taken, cut to `max`. `first` is the
 * suffix of the first try (`' copy'` for a duplicate).
 */
export function uniqueName(
  base: string,
  taken: Iterable<string>,
  options: { max?: number; first?: string } = {},
): string {
  const max = options.max ?? AGENT_NAME_MAX;
  const first = options.first ?? '';
  const keys = new Set([...taken].map(nameKey));
  const fit = (suffix: string) => `${base.slice(0, max - suffix.length).trimEnd()}${suffix}`;
  let candidate = fit(first);
  for (let n = 2; keys.has(nameKey(candidate)); n += 1) candidate = fit(`${first} ${n}`);
  return candidate;
}

/** `<seed>-<base36 now>` cut to 64, kept within the seed alphabet (L10 §5.3). */
export function freshSeed(seed: string, now: number): string {
  return `${seed}-${now.toString(36)}`.slice(0, 64).replace(/-+$/g, '');
}
