import { allowRemoteImageOnce, errorCode, runCommand } from '@/services';

/**
 * Remote images (L03 §5.10): the renderer never loads a remote URL itself. After a click the Core
 * fetches it: **Load once** asks `media.allowOnce` for a token for that one URL, **Always load from
 * this host** asks `media.addHost` (a host-wide row of `media_allowlist`). Both answer through
 * `koda-img://proxy/<base64url(url)>[?t=<token>]`, which main serves from the Core.
 */

export const IMAGE_SCHEME = 'koda-img';

/** Base64url of the UTF-8 bytes of `text`, without padding (the form `koda-img` parses). */
export function base64url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** The `koda-img` address of a remote URL, with the token of a "Load once" when there is one. */
export function proxyUrl(url: string, token?: string): string {
  const base = `${IMAGE_SCHEME}://proxy/${base64url(url)}`;
  return token ? `${base}?t=${encodeURIComponent(token)}` : base;
}

/** `{ url, host }` of an absolute http(s) URL, or null for anything else (never loaded). */
export function remoteOf(raw: string | undefined): { url: string; host: string } | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (parsed.username !== '' || parsed.password !== '') return null;
    return { url: raw, host: parsed.hostname.toLowerCase() };
  } catch {
    return null;
  }
}

export async function loadOnce(url: string): Promise<string | undefined> {
  try {
    return await allowRemoteImageOnce(url);
  } catch (error) {
    if (errorCode(error) !== undefined) return undefined;
    throw error;
  }
}

export async function alwaysLoadHost(host: string): Promise<boolean> {
  try {
    await runCommand('media.addHost', { host });
    return true;
  } catch (error) {
    if (errorCode(error) !== undefined) return false;
    throw error;
  }
}
