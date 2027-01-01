import { isAbsolute, join, normalize } from 'node:path';
import type { ConfigItem } from './files';
import { matchesList, type ConfigLine } from './lines';

/**
 * What the user's file says about one name (L24b §5.2). As in OpenSSH, the first value of a keyword
 * wins. A directive that the built-in transport cannot follow is named, never dropped in silence.
 */

export interface AliasConfig {
  alias: string;
  hostName: string;
  user?: string;
  port?: number;
  /** Full paths, in the order of the file. */
  identityFiles: string[];
  identitiesOnly: boolean;
  /** A path, `none`, or undefined for the agent of the session. */
  identityAgent?: string;
  /** The name to look for in `known_hosts`. */
  hostKeyAlias?: string;
  /** Hops from this computer on, or undefined for a direct way. */
  proxyJump?: string[];
  /** After `%h`, `%p`, `%r` and `%%`. */
  proxyCommand?: string;
  serverAliveSeconds?: number;
  knownHostsFiles?: string[];
  unsupported: string[];
  /** The directive without which there is no way to this host. */
  routeNeeds?: string;
}

export interface ResolveContext {
  home: string;
  /** The user of this computer, for a host without `User`. */
  localUser: string;
  env: Readonly<Record<string, string | undefined>>;
}

/** Directives that the built-in transport does not follow, and the value that turns them off. */
const UNSUPPORTED: Readonly<Record<string, { name: string; off?: RegExp }>> = {
  addressfamily: { name: 'AddressFamily', off: /^any$/i },
  bindaddress: { name: 'BindAddress' },
  bindinterface: { name: 'BindInterface' },
  canonicalizehostname: { name: 'CanonicalizeHostname', off: /^no$/i },
  casignaturealgorithms: { name: 'CASignatureAlgorithms' },
  certificatefile: { name: 'CertificateFile', off: /^none$/i },
  ciphers: { name: 'Ciphers' },
  gssapiauthentication: { name: 'GSSAPIAuthentication', off: /^no$/i },
  hostbasedauthentication: { name: 'HostbasedAuthentication', off: /^no$/i },
  hostkeyalgorithms: { name: 'HostKeyAlgorithms' },
  kexalgorithms: { name: 'KexAlgorithms' },
  knownhostscommand: { name: 'KnownHostsCommand', off: /^none$/i },
  macs: { name: 'MACs' },
  permitlocalcommand: { name: 'PermitLocalCommand', off: /^no$/i },
  pkcs11provider: { name: 'PKCS11Provider', off: /^none$/i },
  proxyusefdpass: { name: 'ProxyUseFdpass', off: /^no$/i },
  revokedhostkeys: { name: 'RevokedHostKeys', off: /^none$/i },
  securitykeyprovider: { name: 'SecurityKeyProvider', off: /^internal$/i },
  // The check of a host key has no switch here (L24b §5.3), so these change nothing.
  stricthostkeychecking: { name: 'StrictHostKeyChecking', off: /^(yes|ask)$/i },
  verifyhostkeydns: { name: 'VerifyHostKeyDNS', off: /^no$/i },
};
const ROUTE = new Set(['hostname', 'port', 'proxyjump', 'proxycommand']);
/** These may stand several times, and each one counts. */
const LISTS = new Set(['identityfile']);

const on = (line: ConfigLine | undefined) => /^(yes|true)$/i.test(line?.args[0] ?? '');
const isNone = (value: string | undefined) => value?.toLowerCase() === 'none';

interface Found {
  first: Map<string, ConfigLine>;
  all: Map<string, ConfigLine[]>;
  /** A `Match` block stands in the file, and whether one of them names a way to the host. */
  match: boolean;
  matchRoute: boolean;
}

/** Walks the file for one name. `Match` blocks are passed over, so nothing in them ever runs. */
function collect(items: readonly ConfigItem[], alias: string): Found {
  const found: Found = { first: new Map(), all: new Map(), match: false, matchRoute: false };
  function walk(list: readonly ConfigItem[], outer: boolean): void {
    let active = outer;
    let inMatch = false;
    for (const item of list) {
      if ('files' in item) {
        for (const file of item.files) walk(file, active);
        continue;
      }
      if (item.key === 'host') {
        inMatch = false;
        active = outer && matchesList(alias, item.args);
      } else if (item.key === 'match') {
        const always = item.args.length === 1 && item.args[0]?.toLowerCase() === 'all';
        inMatch = !always;
        active = outer && always;
        if (outer && !always) found.match = true;
      } else if (inMatch) {
        if (outer && ROUTE.has(item.key)) found.matchRoute = true;
      } else if (active) {
        if (!found.first.has(item.key)) found.first.set(item.key, item);
        if (LISTS.has(item.key))
          found.all.set(item.key, [...(found.all.get(item.key) ?? []), item]);
      }
    }
  }
  walk(items, true);
  return found;
}

/** Replaces `%x`. Undefined when the text has a token that is not in `tokens`. */
export function expandTokens(
  text: string,
  tokens: Readonly<Record<string, string>>,
): string | undefined {
  let known = true;
  const out = text.replace(/%(.?)/gs, (_all, name: string) => {
    if (name === '%') return '%';
    const value = tokens[name];
    if (value === undefined) known = false;
    return value ?? '';
  });
  return known ? out : undefined;
}

export function resolveAlias(
  items: readonly ConfigItem[],
  alias: string,
  ctx: ResolveContext,
  /** What the row of the host sets itself. It wins over the file (R4631). */
  fixed: { address?: string; user?: string; port?: number } = {},
): AliasConfig {
  const { first, all, match, matchRoute } = collect(items, alias);
  const word = (key: string) => first.get(key)?.args[0];
  const unsupported = new Set<string>();
  for (const [key, line] of first) {
    const rule = UNSUPPORTED[key];
    if (rule && !rule.off?.test(line.args[0] ?? '')) unsupported.add(rule.name);
  }
  if (match) unsupported.add('Match');

  const config: AliasConfig = {
    alias,
    hostName: fixed.address ?? alias,
    identityFiles: [],
    identitiesOnly: on(first.get('identitiesonly')),
    unsupported: [],
  };
  const hostName = word('hostname');
  if (fixed.address === undefined && hostName !== undefined)
    config.hostName = expandTokens(hostName, { h: alias }) ?? hostName;
  const user = fixed.user ?? word('user');
  if (user !== undefined) config.user = user;
  const port = Number(word('port'));
  if (fixed.port !== undefined) config.port = fixed.port;
  else if (Number.isInteger(port) && port > 0 && port < 65_536) config.port = port;

  const remoteUser = config.user ?? ctx.localUser;
  const route = { h: config.hostName, p: String(config.port ?? 22), r: remoteUser };
  const named = { ...route, d: ctx.home, n: alias, u: ctx.localUser, i: '' };
  /** A path of the file: `~`, an environment variable or a token may stand in it. */
  const path = (value: string): string | undefined => {
    const home = value === '~' ? ctx.home : value.replace(/^~\//, () => `${ctx.home}/`);
    const filled = home.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_all, name: string) =>
      (ctx.env[name] ?? '').replaceAll('%', '%%'),
    );
    const full = expandTokens(filled, named);
    if (full === undefined || full === '') return undefined;
    // OpenSSH takes two backslashes for one, so a pipe that stands as it is loses its first (R5244).
    const pipe = /^\\{1,2}\.\\pipe\\(.+)$/.exec(full)?.[1];
    if (pipe !== undefined) return `\\\\.\\pipe\\${pipe}`;
    return isAbsolute(full) ? normalize(full) : join(ctx.home, full);
  };

  for (const line of all.get('identityfile') ?? []) {
    const value = line.args[0];
    if (value === undefined || isNone(value)) continue;
    const full = path(value);
    if (full) config.identityFiles.push(full);
    else unsupported.add('IdentityFile');
  }
  const agent = word('identityagent');
  if (agent !== undefined && agent !== 'SSH_AUTH_SOCK') {
    const variable = /^\$([A-Za-z_][A-Za-z0-9_]*)$/.exec(agent)?.[1];
    const full = isNone(agent) ? 'none' : variable ? ctx.env[variable] : path(agent);
    // An agent that cannot be named is no reason to ask another one.
    config.identityAgent = full ?? 'none';
    if (!full) unsupported.add('IdentityAgent');
  }
  const keyName = word('hostkeyalias');
  if (keyName) config.hostKeyAlias = keyName;
  const alive = Number(word('serveraliveinterval'));
  if (Number.isInteger(alive) && alive > 0) config.serverAliveSeconds = Math.min(alive, 3_600);
  const known = first.get('userknownhostsfile');
  if (known)
    config.knownHostsFiles = known.args.flatMap((value) => {
      const full = isNone(value) ? undefined : path(value);
      return full ? [full] : [];
    });

  // The one that stands first wins, as in OpenSSH.
  const order = [...first.keys()];
  const jumpLine = first.get('proxyjump');
  const commandLine = first.get('proxycommand');
  const commandFirst =
    commandLine !== undefined &&
    (!jumpLine || order.indexOf('proxycommand') < order.indexOf('proxyjump'));
  if (commandFirst) {
    const text = commandLine.rest;
    if (text && !isNone(text)) {
      const command = expandTokens(text, route);
      if (command === undefined) {
        unsupported.add('ProxyCommand');
        config.routeNeeds = 'ProxyCommand';
      } else config.proxyCommand = command;
    }
  } else if (jumpLine) {
    const hops = jumpLine.args.join(' ');
    if (hops && !isNone(hops)) {
      const filled = expandTokens(hops, route);
      if (filled === undefined) {
        unsupported.add('ProxyJump');
        config.routeNeeds = 'ProxyJump';
      } else config.proxyJump = filled.split(',').map((hop) => hop.trim());
    }
  }
  const ownRoute = [...ROUTE].some((key) => first.has(key)) || fixed.address !== undefined;
  if (matchRoute && !ownRoute) config.routeNeeds = 'Match';
  config.unsupported = [...unsupported].sort();
  return config;
}

/** Every name of a `Host` line that is no pattern, in the order of the file. */
export function aliasNames(items: readonly ConfigItem[], limit = 1_000): string[] {
  const names = new Set<string>();
  const walk = (list: readonly ConfigItem[]): void => {
    for (const item of list) {
      if ('files' in item) for (const file of item.files) walk(file);
      else if (item.key === 'host')
        for (const name of item.args)
          if (names.size < limit && !/[*?!]/.test(name) && name.length > 0 && name.length <= 256)
            names.add(name);
    }
  };
  walk(items);
  return [...names];
}

/** `[user@]host[:port]` or `ssh://…`, one hop of `ProxyJump`. Undefined when it is neither. */
export function parseHop(hop: string): { host: string; user?: string; port?: number } | undefined {
  const text = hop.replace(/^ssh:\/\//i, '').replace(/\/$/, '');
  const match = /^(?:([^\s@]+)@)?(\[[0-9A-Fa-f:.%]+\]|[^\s:@[\]/]+)(?::(\d{1,5}))?$/.exec(text);
  const host = match?.[2]?.replace(/^\[|\]$/g, '');
  if (!host || host.startsWith('-') || match?.[1]?.startsWith('-')) return undefined;
  const port = match?.[3] === undefined ? undefined : Number(match[3]);
  if (port !== undefined && (port < 1 || port > 65_535)) return undefined;
  return {
    host,
    ...(match?.[1] === undefined ? {} : { user: match[1] }),
    ...(port === undefined ? {} : { port }),
  };
}
