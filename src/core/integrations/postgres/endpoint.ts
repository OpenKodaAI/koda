import { postgresLoopback as loopback } from '../../provider-net';
import * as z from 'zod';
import { bareHost, isIpLiteral } from '@koda/contracts/security/ip';
import { PostgresOptionsSchema, type PostgresOptions } from '@koda/contracts/entities/integrations';
import { KodaError } from '../../kernel';
import type { Connection } from './ports';

const invalid = () => new KodaError('rpc.invalid_input');
const text = z
  .string()
  .min(1)
  .max(63)
  .regex(/^[^\p{Cc}]+$/u);
const credentials = z.object({
  host: z
    .string()
    .min(1)
    .max(253)
    .regex(/^[a-z0-9._:-]+$/),
  port: z.int().min(1).max(65535),
  user: text,
  database: text,
  password: z
    .string()
    .max(8192)
    .regex(/^[^\0]*$/),
});
type Address = Pick<Connection, 'host' | 'port'>;
export function origin({ host, port }: Address) {
  return 'postgresql://' + (host.includes(':') ? '[' + host + ']' : host) + ':' + port;
}
function parseDsn(value: unknown) {
  if (typeof value !== 'string' || value.length > 16384 || /[\s\\#]/.test(value)) throw invalid();
  const url = URL.parse(value);
  if (
    !url ||
    !['postgresql:', 'postgres:'].includes(url.protocol) ||
    !/^\/[^/]+$/.test(url.pathname)
  )
    throw invalid();
  const query = [...url.searchParams];
  if (
    query.length > 1 ||
    query.some(([k, v]) => k !== 'sslmode' || !['disable', 'require', 'verify-full'].includes(v))
  )
    throw invalid();
  try {
    const host = bareHost(url.hostname).toLowerCase().replace(/\.$/, '');
    if (host.includes(':') && !isIpLiteral(host)) throw invalid();
    const fields = credentials.parse({
      host,
      port: Number(url.port || 5432),
      user: decodeURIComponent(url.username),
      database: decodeURIComponent(url.pathname.slice(1)),
      password: decodeURIComponent(url.password),
    });
    return { fields, mode: url.searchParams.get('sslmode') };
  } catch {
    throw invalid();
  }
}
export function connection(value: unknown, options?: PostgresOptions): Connection {
  const input = PostgresOptionsSchema.safeParse(options ?? {});
  if (!input.success) throw invalid();
  const { fields, mode } = parseDsn(value);
  const { host, port } = fields;
  const local = loopback(host);
  const { tls = local ? 'disable' : 'verify-full', timeoutSeconds = 30, risk } = input.data;
  if (mode && mode !== tls) throw invalid();
  if (tls !== 'verify-full' && !(local && tls === 'disable') && !risk) throw invalid();
  if (
    risk &&
    (bareHost(risk.host.toLowerCase()) !== host || risk.port !== port || risk.tls !== tls)
  )
    throw invalid();
  return { ...fields, tls, timeoutSeconds };
}

export function externalId({ user, host, port, database }: Connection) {
  return JSON.stringify([user, host, port, database]);
}
