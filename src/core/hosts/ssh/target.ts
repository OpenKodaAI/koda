import { createHash } from 'node:crypto';
import { KodaError } from '../../kernel';
import type { HostRecord } from '../record';
import {
  parseHop,
  resolveAlias,
  type AliasConfig,
  type ConfigItem,
  type ResolveContext,
} from '../ssh-config';
import { LinkFailure } from './failure';

/** Where one host is and how to get there, from its row and the user's file (L24b §5.2, R4631). */
export interface Target {
  address: string;
  port: number;
  username: string;
  /** Only for a host with an alias. */
  file?: AliasConfig;
  /** The name to look for in `known_hosts`. */
  known: { name: string; port: number; alias?: string };
  proxy?: { command: string; sha256: string; confirmed: boolean };
  /** Hops of the file, from this computer on. A jump host of the row wins over them. */
  hops?: Hop[];
}
export type Hop = NonNullable<ReturnType<typeof parseHop>>;

export const commandHash = (command: string) =>
  createHash('sha256').update(command, 'utf8').digest('hex');

type Address = Pick<
  HostRecord,
  'address' | 'port' | 'username' | 'alias' | 'jumpHostId' | 'proxyCommandSha256'
>;

/** What `~/.ssh/config` says for this row. The row has the last word, except about the port 22. */
export function fileOf(
  host: Address,
  items: readonly ConfigItem[],
  ctx: ResolveContext,
): AliasConfig | undefined {
  if (host.alias === null) return undefined;
  return resolveAlias(items, host.alias, ctx, {
    ...(host.address === null ? {} : { address: host.address }),
    ...(host.username === null ? {} : { user: host.username }),
    ...(host.port === 22 ? {} : { port: host.port }),
  });
}

/** Fails with `host.ssh_config_unsupported` when no way is left. */
export function resolveTarget(
  host: Address,
  items: readonly ConfigItem[],
  ctx: ResolveContext,
): Target {
  const file = fileOf(host, items, ctx);
  const address = file?.hostName ?? host.address;
  if (!address) throw new KodaError('host.invalid', { detail: 'no address' });
  const port = file?.port ?? host.port;
  const target: Target = {
    address,
    port,
    username: file?.user ?? host.username ?? ctx.localUser,
    known: { name: address, port, ...(file?.hostKeyAlias ? { alias: file.hostKeyAlias } : {}) },
    ...(file ? { file } : {}),
  };
  if (host.jumpHostId !== null || !file) return target;
  if (file.routeNeeds !== undefined)
    throw new LinkFailure('needs-user', 'host.ssh_config_unsupported', {
      params: { directive: file.routeNeeds },
    });
  if (file.proxyCommand !== undefined) {
    const sha256 = commandHash(file.proxyCommand);
    const confirmed = host.proxyCommandSha256 === sha256;
    target.proxy = { command: file.proxyCommand, sha256, confirmed };
  }
  if (file.proxyJump) {
    const hops = file.proxyJump.map(parseHop);
    if (hops.some((hop) => hop === undefined))
      throw new LinkFailure('needs-user', 'host.ssh_config_unsupported', {
        params: { directive: 'ProxyJump' },
      });
    target.hops = hops.filter((hop) => hop !== undefined);
  }
  return target;
}
