import type { IncomingMessage } from 'node:http';
import { isIP } from 'node:net';

/** The pure half of the HTTP proxy (L09 §5.11): names, credentials, headers and refusals. */

const PROXY_USER = 'koda';
/** They belong to one connection and are never passed on. */
const HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

const LABEL = /^[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?$/;
const NUMBER = /^(?:\d+|0x[0-9a-f]*)$/;

/**
 * A destination the policy may compare: an IP literal, or a DNS name of letters, digits, `-` and
 * `_` labels (one trailing dot dropped). NUL, `%`, spaces and other bytes never reach the policy or
 * the resolver (adv-m3 guardrails #20). Returns the normalised name, or `null`.
 */
export function normaliseHost(raw: string): string | null {
  const host = raw.toLowerCase().replace(/\.$/, '');
  if (isIP(host) !== 0) return host;
  if (host.length === 0 || host.length > 253) return null;
  const labels = host.split('.');
  if (!labels.every((label) => LABEL.test(label))) return null;
  // `127.1` and `0x7f.1` are addresses. Whether a resolver knows them depends on the system, so
  // they are read here as a browser reads them, and what is no address is no name either (R4854).
  return NUMBER.test(labels.at(-1) ?? '') ? (URL.parse(`http://${host}`)?.hostname ?? null) : host;
}

/** The headers to pass on, as they were written. Also drops what `Connection` names. */
export function keptHeaders(message: IncomingMessage, drop: readonly string[] = []): string[] {
  const named = (message.headers.connection ?? '').split(',').map((x) => x.trim().toLowerCase());
  const out: string[] = [];
  for (let i = 0; i + 1 < message.rawHeaders.length; i += 2) {
    const name = message.rawHeaders[i] ?? '';
    const key = name.toLowerCase();
    if (HOP_HEADERS.has(key) || named.includes(key) || drop.includes(key)) continue;
    out.push(name, message.rawHeaders[i + 1] ?? '');
  }
  return out;
}

/** `host:port` (IPv6 in brackets); the default port when none is given and one is allowed. */
export function parseAuthority(
  authority: string,
  defaultPort: number | null,
): { host: string; port: number } | null {
  const match = /^(\[[0-9a-fA-F:.]+\]|[^:[\]/\s]+)(?::(\d{1,5}))?$/.exec(authority);
  if (!match) return null;
  const host = normaliseHost((match[1] ?? '').replace(/^\[|\]$/g, ''));
  const port = match[2] === undefined ? defaultPort : Number(match[2]);
  if (port === null || !Number.isInteger(port) || port < 1 || port > 65_535 || !host) return null;
  return { host, port };
}

/** The token of `Proxy-Authorization: Basic koda:<token>`, `null` when absent or malformed. */
export function basicToken(value: string | undefined): string | null {
  const match = /^Basic\s+([A-Za-z0-9+/=]+)$/i.exec(value ?? '');
  if (!match) return null;
  const decoded = Buffer.from(match[1] ?? '', 'base64').toString('utf8');
  const colon = decoded.indexOf(':');
  if (colon < 0 || decoded.slice(0, colon) !== PROXY_USER) return null;
  return decoded.slice(colon + 1) || null;
}

const REFUSALS = {
  400: { text: 'Bad Request', headers: {} },
  403: { text: 'Forbidden', headers: { 'X-Proxy-Error': 'blocked-by-koda' } },
  407: {
    text: 'Proxy Authentication Required',
    headers: { 'Proxy-Authenticate': 'Basic realm="koda"' },
  },
  502: { text: 'Bad Gateway', headers: {} },
};
type Refused = keyof typeof REFUSALS;

export function refusal(status: Refused, reason: string) {
  const body = `${reason}\n`;
  const headers: Record<string, string> = {
    ...REFUSALS[status].headers,
    'Content-Type': 'text/plain',
    'Content-Length': String(Buffer.byteLength(body)),
    // A refused host says nothing about the next one. The other refusals leave a body unread.
    ...(status === 403 ? {} : { Connection: 'close' }),
  };
  return { status, headers, body };
}

/** The same refusal for a client whose connection no longer speaks HTTP to Node. */
export function httpResponse(status: Refused, reason: string): string {
  const { headers, body } = refusal(status, reason);
  const lines = Object.entries({ ...headers, Connection: 'close' }).map(([k, v]) => `${k}: ${v}`);
  return [`HTTP/1.1 ${status} ${REFUSALS[status].text}`, ...lines, '', body].join('\r\n');
}
