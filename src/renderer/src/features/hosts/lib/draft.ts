import type { HostDetailView, HostSecrets, InputOf, OutputOf } from '@/services';

export type HostInput = InputOf<'hosts.create'>['host'];
export type HostPatch = InputOf<'hosts.update'>['patch'];
export type SshAlias = OutputOf<'hosts.sshConfigAliases'>[number];

export interface EnvRow {
  key: string;
  value: string;
  secret: boolean;
  /** The host has a value under this name that nobody can see. */
  stored: boolean;
}
/** What the form edits. An empty text is "not given". */
export interface HostDraft {
  name: string;
  alias: string;
  address: string;
  port: string;
  username: string;
  auth: 'agent' | 'key' | 'password';
  keyPath: string;
  passphrase: string;
  password: string;
  /** `system-ssh`: the `ssh` of this computer connects, with everything in the user's file. */
  transport: 'ssh2' | 'system-ssh';
  jumpHostId: string;
  defaultDir: string;
  /** `remote-core`: Koda installs itself there and works without this computer. */
  mode: 'agentless' | 'remote-core';
  concurrency: string;
  env: EnvRow[];
  agentForwarding: boolean;
  keepConnected: boolean;
}
export type DraftError =
  'name' | 'address' | 'port' | 'keyPath' | 'concurrency' | 'env' | 'defaultDir';

export const MAX_ENV = 50;
export const MAX_CONCURRENCY = 16;

export const blankDraft: HostDraft = {
  name: '',
  alias: '',
  address: '',
  port: '22',
  username: '',
  auth: 'agent',
  keyPath: '',
  passphrase: '',
  password: '',
  transport: 'ssh2',
  jumpHostId: '',
  defaultDir: '',
  mode: 'agentless',
  concurrency: '4',
  env: [],
  agentForwarding: false,
  keepConnected: false,
};

export const draftOf = (host: HostDetailView): HostDraft => ({
  ...blankDraft,
  name: host.name,
  alias: host.sshConfigAlias ?? '',
  address: host.address ?? '',
  port: String(host.port),
  username: host.username ?? '',
  auth: host.auth,
  keyPath: host.keyPath ?? '',
  transport: host.transport,
  jumpHostId: host.jumpHostId ?? '',
  defaultDir: host.defaultDir ?? '',
  mode: host.mode ?? 'agentless',
  concurrency: String(host.concurrency),
  env: host.env.map(({ key, value, secret }) => ({
    key,
    value: value ?? '',
    secret: secret === true,
    stored: secret === true,
  })),
  agentForwarding: host.agentForwarding,
  keepConnected: host.keepConnected,
});

const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]{0,254}$/;
const whole = (text: string, min: number, max: number) =>
  /^\d+$/.test(text) && Number(text) >= min && Number(text) <= max;

export function draftErrors(draft: HostDraft): DraftError[] {
  const names = draft.env.map(({ key }) => key.trim());
  const folder = draft.defaultDir.trim();
  const wrong: Record<DraftError, boolean> = {
    name: draft.name.trim() === '',
    address: draft.address.trim() === '' && draft.alias === '',
    port: !whole(draft.port, 1, 65_535),
    keyPath: draft.auth === 'key' && draft.keyPath.trim() === '',
    concurrency: !whole(draft.concurrency, 1, MAX_CONCURRENCY),
    env:
      names.some((name) => !ENV_KEY.test(name)) ||
      new Set(names).size !== names.length ||
      draft.env.some((row) => row.secret && !row.stored && row.value === ''),
    defaultDir: folder !== '' && !/^(~|\/|[A-Za-z]:[\\/]|\\\\)/.test(folder),
  };
  return (Object.keys(wrong) as DraftError[]).filter((key) => wrong[key]);
}

const text = (value: string) => value.trim() || null;

/** Everything but the secrets, which go through a secure form. */
export function toPatch(draft: HostDraft, secretFormId?: `sfm_${string}`) {
  return {
    name: draft.name.trim(),
    address: text(draft.address),
    port: Number(draft.port),
    username: text(draft.username),
    auth: draft.auth,
    keyPath: draft.auth === 'key' ? text(draft.keyPath) : null,
    transport: draft.transport,
    jumpHostId: (draft.jumpHostId || null) as HostInput['jumpHostId'],
    sshConfigAlias: draft.alias || null,
    defaultDir: text(draft.defaultDir),
    mode: draft.mode,
    concurrency: Number(draft.concurrency),
    env: draft.env.map((row) =>
      row.secret
        ? { key: row.key.trim(), secret: true as const }
        : { key: row.key.trim(), value: row.value },
    ),
    agentForwarding: draft.agentForwarding,
    keepConnected: draft.keepConnected,
    ...(secretFormId ? { secretFormId } : {}),
  } satisfies HostInput;
}

export const secretsOf = (draft: HostDraft): HostSecrets => ({
  ...(draft.auth === 'key' && draft.passphrase ? { passphrase: draft.passphrase } : {}),
  ...(draft.auth === 'password' && draft.password ? { password: draft.password } : {}),
  env: Object.fromEntries(
    draft.env.flatMap((row) =>
      row.secret && row.value ? [[row.key.trim(), row.value] as const] : [],
    ),
  ),
});

/** The fields that an entry of `~/.ssh/config` gives. Its other options stay in the file. */
export const fromAlias = (draft: HostDraft, alias: SshAlias): HostDraft => ({
  ...draft,
  alias: alias.alias,
  name: draft.name || alias.alias,
  address: alias.hostName,
  port: String(alias.port ?? 22),
  username: alias.user ?? '',
});
