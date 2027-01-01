import type { HostCapabilities } from '@koda/contracts/views/hosts';
import type { KodaErrorCode } from '@koda/contracts/errors';
import type { OutputOf } from '../../procedures';

/**
 * What answers at an address of the demo. A word in the address picks the machine, so every state of
 * a host can be reached from the "Add host" dialog: `nowhere`, `refuses`, `code`, `windows`, and for its line in `known_hosts`
 * `moved` (another key) and `revoked`.
 */
export interface Peer {
  failure?: { at: 'tcp' | 'auth'; code: KodaErrorCode };
  /** It asks for a one-time code after the key. */
  asksCode: boolean;
  key: { alg: string; sha256: string };
  /** What `~/.ssh/known_hosts` of the demo has for it. */
  inFile?: { sha256: string; revoked: boolean; line: number };
  capabilities: Omit<HostCapabilities, 'probedAt'>;
}

/** 43 characters of a fingerprint that is always the same for one text. */
export function fingerprint(text: string): string {
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let state = 2166136261;
  let out = '';
  for (let i = 0; i < 43; i += 1) {
    state = Math.imul(state ^ text.charCodeAt(i % Math.max(1, text.length)) ^ i, 16777619) >>> 0;
    out += letters.charAt(state % letters.length);
  }
  return `SHA256:${out}`;
}

const TOOLS = {
  tmux: true,
  rg: true,
  docker: false,
  watch: 'native',
  display: { kind: null, permissions: null },
  agentClis: [],
  forgeClis: [],
} as const;

const POSIX: Peer['capabilities'] = {
  ...TOOLS,
  agentClis: [],
  forgeClis: [],
  platform: 'posix',
  os: 'Darwin',
  arch: 'arm64',
  shell: '/bin/zsh',
  folders: { home: '/Users/dev' },
  git: '2.47.1',
  sandbox: { mechanism: 'seatbelt', relay: true },
  forwards: { remoteTcp: true, streamLocal: true },
  posix: { supervisor: 'hook' },
  cpus: 10,
  memTotalBytes: 17_179_869_184,
};
export const MAC: Peer['capabilities'] = {
  ...POSIX,
  osVersion: '15.7',
  display: { kind: 'aqua', permissions: null },
};
/** Without `perl` or `python3`, and with user namespaces closed. */
export const SMALL_LINUX: Peer['capabilities'] = {
  ...POSIX,
  os: 'Linux',
  arch: 'x86_64',
  shell: '/bin/sh',
  folders: { home: '/home/dev' },
  tmux: false,
  rg: false,
  watch: 'polling',
  sandbox: {
    mechanism: null,
    relay: false,
    reasonKey: 'guardrails.sandbox.reason.userns_restricted',
  },
  posix: { supervisor: 'sh' },
  cpus: 2,
  memTotalBytes: 2_147_483_648,
};
export const LINUX: Peer['capabilities'] = {
  ...POSIX,
  os: 'Linux',
  arch: 'x86_64',
  shell: '/bin/bash',
  folders: { home: '/home/dev' },
  sandbox: { mechanism: 'bwrap', relay: false },
  display: { kind: 'x11', permissions: null },
  cpus: 8,
  memTotalBytes: 34_359_738_368,
};
/** Koda has no build for it. `bsd` in an address, and `old` when its Node does not fit. */
export const BSD: Peer['capabilities'] = {
  ...POSIX,
  os: 'FreeBSD',
  arch: 'amd64',
  shell: '/bin/sh',
  folders: { home: '/home/dev' },
  node: '24.12.0',
  portable: { node: true, script: true },
  sandbox: {
    mechanism: null,
    relay: false,
    reasonKey: 'guardrails.sandbox.reason.host_unsupported',
  },
  posix: { supervisor: 'sh' },
};
const OLD_BSD: Peer['capabilities'] = {
  ...BSD,
  node: '22.1.0',
  portable: { node: false, script: true },
};
const { posix: _, ...system } = POSIX;
/** PowerShell only: the helper of Koda may not run there. */
export const WINDOWS: Peer['capabilities'] = {
  ...system,
  platform: 'windows',
  os: 'Windows',
  arch: 'AMD64',
  shell: 'powershell.exe',
  folders: { home: 'C:\\Users\\dev' },
  tmux: false,
  rg: false,
  watch: 'polling',
  sandbox: {
    mechanism: null,
    relay: false,
    reasonKey: 'guardrails.sandbox.reason.host_unsupported',
  },
  forwards: { remoteTcp: true, streamLocal: false },
  windows: {
    driver: 'powershell',
    detach: 'wmi',
    treeKill: 'taskkill',
    atomicWrite: 'replace',
    durableTerminals: false,
    gitCredential: 'env',
    cliHelper: false,
    crashDumpGuard: false,
  },
  cpus: 8,
  memTotalBytes: 34_359_738_368,
};

export function peerAt(address: string): Peer {
  const has = (word: string) => address.toLowerCase().includes(word);
  const failure: Peer['failure'] = has('nowhere')
    ? { at: 'tcp', code: 'host.unreachable' }
    : has('refuses')
      ? { at: 'auth', code: 'host.auth_failed' }
      : undefined;
  const linux = has('small') ? SMALL_LINUX : LINUX;
  const key = { alg: 'ssh-ed25519', sha256: fingerprint(address) };
  const inFile = has('revoked')
    ? { sha256: key.sha256, revoked: true, line: 12 }
    : has('moved')
      ? { sha256: fingerprint(`${address}, before`), revoked: false, line: 7 }
      : undefined;
  return {
    ...(inFile ? { inFile } : {}),
    ...(failure ? { failure } : {}),
    asksCode: has('code'),
    key,
    capabilities: has('bsd')
      ? has('old')
        ? OLD_BSD
        : BSD
      : has('win')
        ? WINDOWS
        : has('mac')
          ? MAC
          : linux,
  };
}

/** `~/.ssh/config` of the demo. */
export const ALIASES: readonly OutputOf<'hosts.sshConfigAliases'>[number][] = [
  {
    alias: 'staging',
    hostName: 'staging.example.com',
    user: 'deploy',
    port: 2222,
    unsupported: [],
  },
  {
    alias: 'behind-proxy',
    hostName: 'inside.example.com',
    user: 'dev',
    proxyCommand: 'cloudflared access ssh --hostname %h',
    unsupported: [],
  },
  {
    alias: 'behind-bastion',
    hostName: 'inner.example.com',
    user: 'dev',
    proxyJump: 'bastion',
    unsupported: [],
  },
  { alias: 'bastion', hostName: 'code.bastion.example.com', user: 'dev', unsupported: [] },
  {
    alias: 'old-server',
    hostName: 'old.example.com',
    unsupported: ['ControlMaster', 'GSSAPIAuthentication'],
  },
];
