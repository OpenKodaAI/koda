import { isIP } from 'node:net';
import { classifyAddress, METADATA_HOSTNAMES } from '@koda/contracts/security/ip';
import { systemResolver } from '../egress';
import { KodaError } from '../../kernel';
import type { PostgresDeps, PostgresConnection } from './ports';
type Address = Pick<PostgresConnection, 'host' | 'port'>;
const blocked = () => new KodaError('net.ssrf_blocked');
export function loopback(host: string) {
  return host === 'localhost' || host === '::1' || (isIP(host) === 4 && host.startsWith('127.'));
}
async function resolve(host: string, deps: PostgresDeps) {
  if (host === 'localhost') return ['127.0.0.1'];
  if (isIP(host)) return [host];
  try {
    return await (deps.resolver ?? systemResolver)(host);
  } catch {
    throw new KodaError('net.unreachable');
  }
}
export async function pin(deps: PostgresDeps, { host, port }: Address) {
  if (METADATA_HOSTNAMES.has(host)) throw blocked();
  const addresses = await resolve(host, deps);
  if (!addresses[0]) throw new KodaError('net.unreachable');
  for (const address of addresses) {
    const type = classifyAddress(address);
    if (
      !isIP(address) ||
      !type ||
      (!['global', 'private', 'cgnat'].includes(type) && !(type === 'loopback' && loopback(host)))
    )
      throw blocked();
  }
  if (loopback(host) && (await deps.kodaPorts.list()).includes(port)) throw blocked();
  return addresses[0];
}
