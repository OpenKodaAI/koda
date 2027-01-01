const LOOPBACK = ['localhost', '127.0.0.1', '[::1]'];

/**
 * A DSN of Sentry: `https://<key>@<server>/<project>`. An empty text is `null`, which is the
 * address of this version, and undefined is a text that names no project (L29 §5.9.2).
 */
export function crashAddress(text: string): string | null | undefined {
  if (text === '') return null;
  if (!URL.canParse(text)) return undefined;
  const { protocol, hostname, username, pathname } = new URL(text);
  const safe = protocol === 'https:' || (protocol === 'http:' && LOOPBACK.includes(hostname));
  const named =
    /^[A-Za-z0-9]{1,128}$/.test(username) && /^(\/[\w.-]+)*\/\d{1,20}\/?$/.test(pathname);
  return safe && named ? text : undefined;
}
