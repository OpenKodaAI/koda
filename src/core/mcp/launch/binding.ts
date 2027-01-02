import { KodaError } from '../../kernel';
import type { AccountBinding } from './ports';
import type { Deps } from './prepare';
import { type Server, configHash } from './identity';
import { resolveBinary, invalid } from './review';
import { endpointUrl, prepareFields } from './fields';

export const accountName = (id: string) => 'account-' + id.toLowerCase();

export function accountDraft(binding: AccountBinding, id: string) {
  return { ...binding.draft, name: accountName(id), autoAcceptToolChanges: true };
}

async function assertCurrent(d: Deps, row: Server, binding: AccountBinding) {
  const draft = accountDraft(binding, row.accountId ?? invalid());
  if (draft.launch?.kind === 'binary') {
    const resolved = await resolveBinary(draft.launch.command, draft.args ?? [], d.env.PATH ?? '');
    draft.launch = { kind: 'binary', command: resolved.command };
    draft.args = resolved.args;
  }
  const { config } = await prepareFields(d, draft, { drop: true });
  if (
    row.config.name !== accountName(row.accountId ?? invalid()) ||
    configHash(config, row.pins, []) !== row.hash ||
    row.config.urlMissing
  )
    throw new KodaError('mcp.hash_stale');
  const launch = config.launch;
  if (launch?.kind === 'npm' && (!binding.integrity || row.pins.integrity !== binding.integrity))
    throw new KodaError('mcp.hash_stale');
  if (launch?.kind === 'pypi') {
    const lock = await d.locks.get(row.pins.lockId ?? invalid());
    if (
      !binding.integrity ||
      !lock
        .toString()
        .split(/\r?\n/)
        .includes(launch.name + '==' + launch.version + ' --hash=' + binding.integrity)
    )
      throw new KodaError('mcp.hash_stale');
  }
}
export async function boundValues(d: Deps, row: Server, id: string, signal: AbortSignal) {
  if (!d.accountBinding) throw new KodaError('mcp.not_running');
  const binding = await d.accountBinding(id, signal);
  await assertCurrent(d, row, binding);
  const { env, settings = {}, headers, secretUrl } = binding;
  let url = row.config.url;
  if (secretUrl) {
    if (!url || endpointUrl(url).origin !== endpointUrl(secretUrl).origin) invalid();
    url = secretUrl;
  }
  const args = row.config.args.map((a) => (typeof a === 'string' ? a : invalid()));
  const exact = Object.values(env);
  headers.forEach((v) => exact.push(v));
  if (secretUrl) exact.push(secretUrl);
  d.redactor.prime('child:' + row.id, exact);
  return { args, env, settings, url, headers: new Headers(headers) };
}
