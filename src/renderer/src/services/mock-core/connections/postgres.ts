import { bareHost, isIpLiteral, parseIPv4 } from '@koda/contracts/security/ip';
import type {
  IntegrationAccountView,
  PostgresOptions,
} from '@koda/contracts/entities/integrations';
import { hashOf } from './config';

export type Destination = { identity: string; host: string; port: number; mode: string | null };
export type Transport = NonNullable<IntegrationAccountView['postgres']>;

function validName(s: string) {
  return !!s && s.length <= 63 && !/\p{Cc}/u.test(s);
}

// Only a destination and a digest of the account identity survive submission, never a DSN.
export async function postgresDestination(value: string): Promise<Destination | undefined> {
  if (value.length > 16384 || /[\s\\#]/.test(value)) return;
  const url = URL.parse(value);
  if (
    !url ||
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !/^\/[^/]+$/.test(url.pathname)
  )
    return;
  const query = [...url.searchParams];
  if (
    query.length > 1 ||
    query.some(([k, v]) => k !== 'sslmode' || !['disable', 'require', 'verify-full'].includes(v))
  )
    return;
  const host = bareHost(url.hostname).toLowerCase().replace(/\.$/, '');
  const port = Number(url.port || 5432);
  if (!/^[a-z0-9._:-]{1,253}$/.test(host) || (host.includes(':') && !isIpLiteral(host)) || port < 1)
    return;
  try {
    const name = decodeURIComponent(url.username),
      db = decodeURIComponent(url.pathname.slice(1));
    if (
      !validName(name) ||
      !validName(db) ||
      !/^[^\0]{0,8192}$/.test(decodeURIComponent(url.password))
    )
      return;
    return {
      host,
      port,
      mode: url.searchParams.get('sslmode'),
      identity: await hashOf([host, port, name, db]),
    };
  } catch {
    return;
  }
}
export function postgresTransport(
  destination: Destination,
  options?: PostgresOptions,
): Transport | undefined {
  const { host, port, mode } = destination;
  const local = host === 'localhost' || host === '::1' || parseIPv4(host)?.[0] === 127;
  const { tls = local ? 'disable' : 'verify-full', timeoutSeconds = 30, risk } = options ?? {};
  if (mode && mode !== tls) return;
  if (tls !== 'verify-full' && !(local && tls === 'disable') && !risk) return;
  if (
    risk &&
    (bareHost(risk.host.toLowerCase()) !== host || risk.port !== port || risk.tls !== tls)
  )
    return;
  return { tls, timeoutSeconds, roleCanWrite: null };
}
