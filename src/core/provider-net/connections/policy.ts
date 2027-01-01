import { bareHost, classifyAddress, CLEARTEXT_OK } from '@koda/contracts/security/ip';
import { KodaError } from '../../kernel';
import type { ConnectionPolicy } from '../connection-transport';
import type { HostResolver } from '../egress';
import { blocked, checkShape, portOf, type CheckedTarget } from '../guarded/address';
import { CONSUMERS } from '../guarded/consumers';

const MiB = 1024 * 1024;
const runtimeHosts = [
  'nodejs.org',
  'unofficial-builds.nodejs.org',
  'github.com',
  'release-assets.githubusercontent.com',
];
const publicMethods = ['GET', 'POST', 'DELETE'];
function registry(url: URL) {
  switch (url.hostname) {
    case 'registry.modelcontextprotocol.io':
      return url.pathname === '/v0.1/servers';
    case 'registry.npmjs.org':
      return url.pathname !== '/';
    case 'pypi.org':
      return /^\/pypi\/[^/]+(?:\/[^/]+)?\/json$/.test(url.pathname);
    default:
      return false;
  }
}
function allow(condition: boolean) {
  if (!condition) throw blocked('destination');
}
export function limits(url: URL, method: string, p: ConnectionPolicy) {
  const defaults = CONSUMERS['mcp-oauth'];
  switch (p.kind) {
    case 'registry':
      allow(method === 'GET' && registry(url));
      return { ...defaults, maxBytes: 16 * MiB };
    case 'runtime':
      allow(
        method === 'GET' &&
          p.origins.includes(url.origin) &&
          runtimeHosts.includes(url.hostname) &&
          Number.isSafeInteger(p.maxBytes) &&
          p.maxBytes > 0,
      );
      return {
        ...defaults,
        maxBytes: Math.min(p.maxBytes, 256 * MiB),
        connectMs: 10000,
        totalMs: 120000,
      };
    case 'integration':
      allow(
        p.origins.includes(url.origin) &&
          [...publicMethods, 'PUT', 'PATCH', 'HEAD'].includes(method),
      );
      return { ...defaults, maxBytes: 64 * MiB, totalMs: 120000 };
    case 'mcp':
      allow(p.origin === url.origin && publicMethods.includes(method));
      return { ...defaults, maxBytes: 32 * MiB, totalMs: 1800000 };
    case 'mcp-oauth':
      allow(publicMethods.includes(method));
      return defaults;
  }
}
function approved(url: URL, p: ConnectionPolicy) {
  switch (p.kind) {
    case 'mcp':
      return p.origin === url.origin;
    case 'mcp-oauth':
      return p.serverOrigin === url.origin || p.allowedOrigins.includes(url.origin);
    case 'integration':
      return p.configuredOrigin === url.origin;
    default:
      return false;
  }
}
async function addresses(host: string, resolve: HostResolver) {
  if (host === 'localhost') return ['127.0.0.1'];
  if (classifyAddress(host)) return [host];
  try {
    return await resolve(host);
  } catch {
    throw new KodaError('net.unreachable');
  }
}
function restrictedDestination(answers: readonly string[], port: number) {
  let restricted = port !== 443;
  for (const answer of answers) {
    const cls = classifyAddress(bareHost(answer));
    if (!cls || (cls !== 'global' && !CLEARTEXT_OK.has(cls))) throw blocked('address');
    if (cls !== 'global') restricted = true;
  }
  return restricted;
}
export async function pin(
  url: URL,
  p: ConnectionPolicy,
  resolve: HostResolver,
): Promise<CheckedTarget> {
  checkShape(url, { httpsOnly: false });
  const port = portOf(url);
  const host = bareHost(url.hostname).toLowerCase().replace(/\.$/, '');
  allow(port > 0 && !url.hash);
  const local = ['localhost', '127.0.0.1', '::1'].includes(host);
  const configured = p.kind === 'mcp' || (p.kind === 'mcp-oauth' && p.serverOrigin === url.origin);
  allow(url.protocol === 'https:' || (local && configured));
  const exempt = approved(url, p);
  if (port !== 443 && !exempt && p.kind !== 'mcp-oauth') throw blocked('port');
  const answers = await addresses(host, resolve);
  if (!answers.length) throw new KodaError('net.unreachable');
  const restricted = restrictedDestination(answers, port);
  if (restricted && !exempt) throw blocked(p.kind === 'mcp-oauth' ? 'private_origin' : 'address');
  const address = bareHost(answers[0] ?? '');
  return { host, port, address, loopback: classifyAddress(address) === 'loopback' };
}
const forbidden =
  /^(?:cookie2?|referer|origin|host|content-length|connection|upgrade|transfer-encoding|accept-encoding|te|trailer|expect|forwarded|via|proxy-.*|sec-.*|x-forwarded-.*)$/i;
export function headersFor(request: Request, p: ConnectionPolicy) {
  const headers = new Headers();
  for (const [key, value] of request.headers) {
    if (forbidden.test(key)) continue;
    if (p.kind === 'registry' || p.kind === 'runtime') {
      if (['accept', 'if-none-match', 'if-modified-since'].includes(key)) headers.set(key, value);
    } else if (p.kind === 'mcp-oauth') {
      if (
        ['accept', 'content-type'].includes(key) ||
        (key === 'authorization' && request.method !== 'GET')
      )
        headers.set(key, value);
    } else headers.set(key, value);
  }
  headers.set('user-agent', CONSUMERS['mcp-oauth'].userAgent);
  return Object.fromEntries(headers);
}
