const url = (text: string) => (URL.canParse(text) ? new URL(text) : undefined);

/** An https origin without a path (L24 §5.1). Empty means none. */
export function parseOrigin(text: string): string | null | undefined {
  if (text === '') return null;
  const parsed = url(text);
  return parsed?.protocol === 'https:' &&
    parsed.pathname === '/' &&
    !parsed.search &&
    !parsed.hash &&
    !parsed.username
    ? parsed.origin
    : undefined;
}

/** The address of a relay: https, and a path is allowed (L24 §5.8). */
export function parseRelay(text: string): string | null | undefined {
  if (text === '') return null;
  const parsed = url(text);
  return parsed?.protocol === 'https:' && !parsed.search && !parsed.hash && !parsed.username
    ? text
    : undefined;
}

/** The name of a header. */
export function parseHeader(text: string): string | null | undefined {
  if (text === '') return null;
  return /^[A-Za-z0-9-]{1,64}$/.test(text) ? text : undefined;
}
