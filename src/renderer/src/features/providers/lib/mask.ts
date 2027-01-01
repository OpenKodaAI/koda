/** Dots of a plausible length for a hidden key, keeping its visible prefix and suffix. */
export function concealMasked(masked: string): string {
  const [head = '', tail = ''] = masked.split('…');
  return `${head}${'•'.repeat(24)}${tail}`;
}

/** Light sanity check before calling the provider. */
export function looksLikeKey(key: string): boolean {
  const trimmed = key.trim();
  return trimmed.length >= 16 && !/\s/.test(trimmed);
}
