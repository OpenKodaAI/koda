import { KodaError } from '@koda/contracts/errors';
import type { HostEnvEntry } from '@koda/contracts/views/hosts';
import type { MockContext } from '../handlers/types';
import { fail } from '../kernel';
import type { InputOf } from '../../procedures';
import { drop } from './link';
import { ALIASES, fingerprint } from './peer';
import type { MockHost } from './state';

/** `hosts.create` and `hosts.update`: what the Core refuses is refused here too (L24b §3.1). */

export type HostDraft = InputOf<'hosts.create'>['host'];
export type HostPatch = InputOf<'hosts.update'>['patch'];

const REACH = [
  'address',
  'port',
  'username',
  'auth',
  'keyPath',
  'jumpHostId',
  'transport',
  'sshConfigAlias',
  'mode',
] as const satisfies readonly (keyof HostPatch)[];

const invalid = (field: string): never => {
  throw new KodaError('host.invalid', { params: { field } });
};

/** Which secrets came with the form. The mock keeps no value of them. */
function secretsOf(ctx: MockContext, draft: HostPatch, id?: string): string[] {
  if (!draft.secretFormId) return [];
  const form = ctx.state.providers.forms.get(draft.secretFormId);
  if (form?.kind !== 'host' || form.clientId !== ctx.clientId || form.targetId !== id)
    return fail('secure_form.not_found');
  if (form.state !== 'submitted' || form.claimed) return fail('secure_form.expired');
  return form.fieldNames;
}

function check(ctx: MockContext, draft: HostPatch, host?: MockHost): void {
  const { hosts } = ctx.state;
  const { keyPath, defaultDir, jumpHostId, name } = draft;
  const isSystem = (draft.transport ?? host?.transport) === 'system-ssh';
  // The user's own `ssh` finds its jump hosts in the user's file (R4866).
  if (isSystem && (jumpHostId === undefined ? host?.jumpHostId : jumpHostId)) invalid('jumpHostId');
  if (keyPath && !/^(\/|~\/|[A-Za-z]:[\\/])/.test(keyPath)) invalid('keyPath');
  if (defaultDir && !/^(\/|[A-Za-z]:[\\/])/.test(defaultDir)) invalid('defaultDir');
  const address = draft.address === undefined ? host?.address : draft.address;
  const alias = draft.sshConfigAlias === undefined ? host?.sshConfigAlias : draft.sshConfigAlias;
  if (!address && !alias) invalid('address');
  if (name && [...hosts.rows.values()].some((row) => row.id !== host?.id && row.name === name))
    fail('host.name_taken');
  if (!jumpHostId) return;
  for (let at: string | undefined = jumpHostId, count = 1; at; count += 1) {
    if (at === host?.id || count > 3) fail('host.jump_cycle');
    const row = hosts.rows.get(at);
    if (row?.kind !== 'ssh' || row.archivedAt) invalid('jumpHostId');
    at = row?.jumpHostId;
  }
}

function envOf(draft: HostPatch, given: string[], before: HostEnvEntry[]): HostEnvEntry[] {
  const kept = new Set(before.filter(({ secret }) => secret).map(({ key }) => key));
  const entries = draft.env ?? [];
  if (new Set(entries.map(({ key }) => key)).size !== entries.length) invalid('env');
  return entries.map((entry) => {
    if ('value' in entry) return { key: entry.key, value: entry.value };
    if (!kept.has(entry.key) && !given.includes(`env_${entry.key}`)) invalid('env');
    return { key: entry.key, secret: true };
  });
}

/** The columns of `draft` on a host. `null` takes one away, and what is absent stays. */
function write(ctx: MockContext, host: MockHost, draft: HostPatch, formTarget?: string): void {
  const given = secretsOf(ctx, draft, formTarget);
  const env = draft.env ? envOf(draft, given, host.env) : host.env;
  const {
    secretFormId: _form,
    env: _env,
    mode = host.mode,
    name = host.name,
    port = host.port,
    auth = host.auth,
    transport = host.transport,
    concurrency = host.concurrency,
    agentForwarding = host.agentForwarding,
    keepConnected = host.keepConnected,
    ...open
  } = draft;
  if (host.mode === 'remote-core' && mode === 'agentless' && host.autonomyOn)
    fail('host.autonomy_on');
  const movedKey = draft.keyPath !== undefined && draft.keyPath !== (host.keyPath ?? null);
  const stored = auth === host.auth && !(auth === 'key' && movedKey) && host.secretStored;
  const settings = {
    mode,
    name,
    port,
    auth,
    transport,
    concurrency,
    agentForwarding,
    keepConnected,
  };
  Object.assign(host, settings, { env, updatedAt: ctx.kernel.iso() });
  for (const field of CLEARED) put(host, field, open[field]);
  host.secretStored =
    auth !== 'agent' && (stored || given.includes(auth === 'key' ? 'passphrase' : 'password'));
  proxyOf(host);
  const form = draft.secretFormId && ctx.state.providers.forms.get(draft.secretFormId);
  if (form) form.claimed = true;
}

const CLEARED = [
  'address',
  'username',
  'keyPath',
  'jumpHostId',
  'defaultDir',
  'sshConfigAlias',
] as const;

function put(
  host: MockHost,
  field: (typeof CLEARED)[number],
  value: string | null | undefined,
): void {
  if (value === undefined) return;
  if (value === null) delete host[field];
  else Object.assign(host, { [field]: value });
}

function proxyOf(host: MockHost): void {
  const alias = ALIASES.find((one) => one.alias === host.sshConfigAlias);
  const command = alias?.proxyCommand?.replaceAll('%h', alias.hostName);
  if (command === undefined) {
    delete host.proxyCommand;
    return;
  }
  const sha256 = Array.from(fingerprint(command), (letter) =>
    (letter.charCodeAt(0) % 16).toString(16),
  )
    .join('')
    .padEnd(64, '0')
    .slice(0, 64);
  if (host.proxyCommand?.sha256 !== sha256)
    host.proxyCommand = { command, sha256, confirmed: false };
}

export function create(ctx: MockContext, draft: HostDraft): MockHost {
  check(ctx, draft);
  const { hosts } = ctx.state;
  const host = hosts.create(draft.name);
  try {
    write(ctx, host, draft);
  } catch (error) {
    hosts.rows.delete(host.id);
    throw error;
  }
  return host;
}

function changesReach(host: MockHost, patch: HostPatch): boolean {
  const now: Partial<Record<(typeof REACH)[number], unknown>> = host;
  return (
    patch.secretFormId !== undefined ||
    REACH.some((key) => patch[key] !== undefined && patch[key] !== (now[key] ?? null))
  );
}

/** The Koda there and what it runs stay with the other copy (L24b §5.22). */
function leaveNamespace(ctx: MockContext, host: MockHost): void {
  host.core = { state: 'none' };
  host.autonomyOn = false;
  host.boot = 'none';
  host.cleanupPending = false;
  delete host.corePlace;
  ctx.state.installs.forget(host.id);
}

export function update(
  ctx: MockContext,
  host: MockHost,
  { patch, resetNamespace }: Pick<InputOf<'hosts.update'>, 'patch' | 'resetNamespace'>,
): void {
  check(ctx, patch, host);
  const reach = changesReach(host, patch) || resetNamespace === true;
  const astray = host.link.error === 'host.place_changed';
  if (reach && host.runs > 0 && !astray) fail('host.busy');
  if (resetNamespace && astray) fail('host.place_changed');
  write(ctx, host, patch, host.id);
  if (resetNamespace) leaveNamespace(ctx, host);
  if (reach) drop(ctx, host, 'edited');
}
