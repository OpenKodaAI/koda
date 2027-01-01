import { KodaError } from '@koda/contracts/errors';
import type { HostKeyCheck } from '@koda/contracts/views/hosts';
import { ALIASES, peerAt, type Peer } from './peer';
import type { MockHost, MockHosts } from './state';

/** What is between this computer and a host, and what its key is compared with (L24b §5.2, §5.3). */

type Place = Pick<MockHost, 'address' | 'sshConfigAlias'>;
const aliasOf = ({ sshConfigAlias }: Place) =>
  ALIASES.find(({ alias }) => alias === sshConfigAlias);
export const addressOf = (host: Place): string => host.address ?? aliasOf(host)?.hostName ?? '';
export const peerOf = (host: Place): Peer => peerAt(addressOf(host));

/** The host in front of this one. One that only the user's file names has a hidden row (R4633). */
export function jumpOf(
  hosts: MockHosts,
  host: Pick<MockHost, 'jumpHostId' | 'sshConfigAlias'>,
  make = false,
): MockHost | undefined {
  if (host.jumpHostId) return hosts.get(host.jumpHostId);
  const name = aliasOf(host)?.proxyJump;
  if (name === undefined) return undefined;
  const row = [...hosts.rows.values()].find((one) => one.hidden && one.sshConfigAlias === name);
  if (row || !make) return row;
  const made = hosts.create(name);
  Object.assign(made, { hidden: true, sshConfigAlias: name });
  hosts.changed(made.id);
  return made;
}

export function wayTo(hosts: MockHosts, host: MockHost): MockHost['id'][] {
  const way: MockHost['id'][] = [];
  for (let at = jumpOf(hosts, host); at; at = jumpOf(hosts, at)) way.unshift(at.id);
  return way;
}

/** The hosts behind this one asked for nothing themselves, so they start again. */
export function release(hosts: MockHosts, jump: MockHost): void {
  for (const { id, link } of hosts.rows.values()) {
    if (link.via !== jump.id) continue;
    link.state = 'idle';
    delete link.via;
    delete link.error;
    hosts.changed(id);
  }
}

export function checkKey(host: Pick<MockHost, 'hostKey' | 'knownHosts'> & Place): HostKeyCheck {
  const { key, inFile } = peerOf(host);
  const line = host.knownHosts === undefined ? inFile : host.knownHosts;
  const { hostKey } = host;
  const known = line && {
    ...{ alg: key.alg, sha256: line.sha256, from: 'known_hosts' as const },
    ...{ file: '~/.ssh/known_hosts', line: line.line },
  };
  if (known && line.revoked && line.sha256 === key.sha256)
    return { verdict: 'revoked', against: known };
  const stored = hostKey && { alg: hostKey.alg, sha256: hostKey.sha256 };
  if (stored && hostKey.confirmedAt)
    return {
      verdict: stored.sha256 === key.sha256 ? 'match' : 'changed',
      against: { ...stored, from: 'koda' },
    };
  if (known && !line.revoked)
    return { verdict: line.sha256 === key.sha256 ? 'match' : 'changed', against: known };
  return stored
    ? { verdict: 'unknown', against: { ...stored, from: 'import' } }
    : { verdict: 'unknown' };
}

/** What the key stops, as an error. */
export function refusalOf(verdict: HostKeyCheck['verdict']) {
  if (verdict === 'match') return undefined;
  return verdict === 'unknown'
    ? ({ state: 'awaiting_trust', error: 'host.untrusted_key' } as const)
    : ({ state: 'blocked', error: 'host.key_mismatch' } as const);
}

/** `hosts.trustKey`: exactly the key that was shown, and never one that the file forbids. */
export function trust(host: MockHost, sha256: unknown, at: string): void {
  const { shownKey } = host.link;
  if (!shownKey || shownKey.sha256 !== sha256) throw new KodaError('host.key_mismatch_unconfirmed');
  if (checkKey(host).verdict === 'revoked') throw new KodaError('host.key_mismatch');
  host.hostKey = { ...shownKey, confirmedAt: at };
}
