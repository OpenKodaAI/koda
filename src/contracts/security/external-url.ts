/**
 * External-URL allow-list (L03 §5.12). Every URL handed to the OS browser passes this one function:
 * the Core checks it before it asks main (`os.openExternal`, L01 §3.6), and main checks it again
 * before `shell.openExternal` and in the new-window handler (L03 §5.8). A refused URL is answered
 * with `net.blocked_scheme` and nothing is opened. Pure, no imports: safe in every process.
 *
 * | source   | allowed                                                                              |
 * | -------- | ------------------------------------------------------------------------------------ |
 * | `server` | `https:`; `http:` only on a loopback host (`127.0.0.0/8`, `::1`, `localhost`)        |
 * | `link`   | the `server` set, plus `http:` to any host and `mailto:`                             |
 *
 * For both sources the URL must parse with the WHATWG parser and carry no userinfo and no control
 * characters; `file:`, `smb:`, `javascript:`, `data:`, protocol-handler schemes and every other
 * scheme are refused.
 */

/**
 * `server`: supplied by a server, vendor or metadata document (OAuth endpoints, device-flow URIs,
 * MCP URL elicitations, sign-in URLs from an API answer). `link`: clicked by the user in rendered
 * content, or typed by the user.
 */
export type ExternalUrlSource = 'server' | 'link';

export const EXTERNAL_URL_SOURCES: readonly ExternalUrlSource[] = ['server', 'link'];

/** Longest URL accepted; longer ones are refused rather than truncated. */
export const EXTERNAL_URL_MAX_LENGTH = 8_192;

/**
 * C0 controls, DEL and C1 controls. The WHATWG parser silently drops tab and newline and trims
 * leading/trailing C0 and space, so the raw string is checked before parsing.
 */
function hasControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

const IPV4_LOOPBACK = /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/;

function parse(url: string): URL | undefined {
  try {
    return new URL(url);
  } catch {
    return undefined;
  }
}

/** True when the raw authority (`//…` up to the path) holds an `@`, even an empty userinfo. */
function hasUserinfo(raw: string, parsed: URL): boolean {
  if (parsed.username !== '' || parsed.password !== '') return true;
  const start = raw.indexOf('//');
  if (start < 0) return false;
  const rest = raw.slice(start + 2);
  const end = rest.search(/[/?#\\]/);
  const authority = end < 0 ? rest : rest.slice(0, end);
  return authority.includes('@');
}

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === 'localhost' || host === '[::1]' || IPV4_LOOPBACK.test(host);
}

export function isOpenableExternalUrl(url: string, source: ExternalUrlSource): boolean {
  if (typeof url !== 'string' || url.length === 0 || url.length > EXTERNAL_URL_MAX_LENGTH) {
    return false;
  }
  if (hasControlCharacter(url) || url.trim() !== url) return false;
  if (source !== 'server' && source !== 'link') return false;
  const parsed = parse(url);
  if (!parsed) return false;
  switch (parsed.protocol) {
    case 'https:':
      return parsed.hostname !== '' && !hasUserinfo(url, parsed);
    case 'http:':
      if (parsed.hostname === '' || hasUserinfo(url, parsed)) return false;
      return source === 'link' || isLoopbackHost(parsed.hostname);
    case 'mailto:':
      return source === 'link' && parsed.pathname.length > 0;
    default:
      return false;
  }
}
