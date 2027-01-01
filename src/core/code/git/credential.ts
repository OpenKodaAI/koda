import * as z from 'zod';

const frame = z
  .string()
  .max(65536)
  .refine((value) => !value.includes('\0') && !/\r(?!\n)/.test(value));

/** A single helper get can ask for a username, a password, or both. */
export function matchesGitCredential(request: string, url: URL): boolean {
  if (
    !frame.safeParse(request).success ||
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.hash ||
    url.search
  )
    return false;
  const fields = new Map<string, string>();
  let ended = false;
  for (const line of request.split(/\r?\n/)) {
    if (!line) {
      ended = true;
      continue;
    }
    const index = line.indexOf('=');
    if (ended || index < 1) return false;
    const key = line.slice(0, index);
    if (!['protocol', 'host', 'path'].includes(key)) continue;
    if (fields.has(key)) return false;
    fields.set(key, line.slice(index + 1));
  }
  const host = fields.get('host')?.toLowerCase();
  if (
    fields.get('protocol') !== 'https' ||
    !(host === url.host || (!url.port && host === url.hostname + ':443'))
  )
    return false;
  try {
    return fields.get('path') === decodeURIComponent(url.pathname.slice(1));
  } catch {
    return false;
  }
}
