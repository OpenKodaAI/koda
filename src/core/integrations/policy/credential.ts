import { isDeepStrictEqual } from 'node:util';
import * as z from 'zod';
import { SecretRefSchema, type SecretRef } from '@koda/contracts/entities/vault';
import type { KodaInputs } from '@koda/contracts/rpc';
import type { ConnectionCaller } from '@koda/contracts/rpc/connection-service';
import { KodaError } from '../../kernel';
import { tokens } from './eligible';
import type { CredentialDeps } from './ports';
import { changed, forbid } from './store';

const credential = z.strictObject({ token: SecretRefSchema });
const verified = z.strictObject({
  externalId: z.string().min(1).max(4096),
  scopes: z
    .array(
      z
        .string()
        .min(1)
        .max(256)
        .regex(/^[!-~]+$/),
    )
    .max(256),
  allowedOrigins: z
    .array(z.url({ protocol: /^https$/ }).refine((raw) => new URL(raw).origin === raw))
    .min(1)
    .max(32),
});
interface Identity {
  external_id: string;
  base_url: string | null;
  api_secret_ref: string | null;
  api_scopes: string;
  status: string;
}
function invalid(): never {
  throw new KodaError('integrations.api_credential_invalid');
}
function account(deps: CredentialDeps, id: string, accountId: string) {
  const row = deps.db.conn
    .prepare<[string, string], Identity>(
      'select external_id,base_url,api_secret_ref,api_scopes,status from integration_accounts where integration_id=? and id=?',
    )
    .get(id, accountId);
  if (!row) throw new KodaError('integrations.account_not_found');
  return row;
}
function checkForm(deps: CredentialDeps, form: string, ref: SecretRef) {
  const unclaimed = deps.db.conn
    .prepare(
      `select 1 from secure_forms f join secrets s on s.id=substr(?,length('secret://')+1)
      where f.id=? and f.origin='ui' and f.purpose_key='integrations.apiCredential'
      and json_array_length(f.fields)=1 and json_extract(f.fields,'$[0].name')='token'
      and json_extract(f.fields,'$[0].kind')='secret'
      and f.claimed_by is null and s.owner_kind is null and s.owner_id is null and s.status='ok'`,
    )
    .get(ref, form);
  if (!unclaimed) invalid();
}
function checkOwner(deps: CredentialDeps, owner: string, ref: string) {
  if (!SecretRefSchema.safeParse(ref).success) invalid();
  const bound = deps.db.conn
    .prepare(
      `select 1 from secrets where id=substr(?,length('secret://')+1) and owner_kind='account'
       and owner_id=? and status='ok' and allowed_origins is not null`,
    )
    .get(ref, owner);
  if (!bound) invalid();
}
async function probe(
  deps: CredentialDeps,
  id: string,
  accountId: string,
  form: string,
  signal: AbortSignal | undefined,
) {
  const formData = credential.safeParse(deps.secrets.peekForm(form));
  if (!formData.success) invalid();
  const ref = formData.data.token;
  checkForm(deps, form, ref);
  if (signal?.aborted) throw new KodaError('rpc.cancelled');
  try {
    const result = verified.parse(await deps.probeApi({ id, accountId, ref, signal }));
    return { ...result, ref, form };
  } catch {
    if (signal?.aborted) throw new KodaError('rpc.cancelled');
    invalid();
  }
}
export function credentialCommands(deps: CredentialDeps) {
  function requireApiScopes(id: string, accountId: string, required: readonly string[]) {
    const row = account(deps, id, accountId);
    if (row.status !== 'connected') throw new KodaError('integrations.account_expired');
    if (!row.api_secret_ref) throw new KodaError('integrations.api_credential_required');
    checkOwner(deps, accountId + ':api', row.api_secret_ref);
    const held = tokens(row.api_scopes);
    for (const scope of required)
      if (!held.has(scope))
        throw new KodaError('integrations.scope_missing', { params: { scope } });
  }
  async function setApiCredential(
    input: KodaInputs['integrations']['setApiCredential'],
    caller: ConnectionCaller,
  ) {
    const { id, accountId, secretFormId } = input;
    if (caller.principal !== 'local-desktop') forbid();
    deps.catalogue.get(id);
    const before = account(deps, id, accountId);
    const candidate = secretFormId
      ? await probe(deps, id, accountId, secretFormId, caller.signal)
      : null;
    if (candidate && candidate.externalId !== before.external_id)
      throw new KodaError('integrations.api_credential_wrong_account');
    return deps.db.write((tx) => {
      if (caller.signal?.aborted) throw new KodaError('rpc.cancelled');
      if (!isDeepStrictEqual(before, account(deps, id, accountId)))
        throw new KodaError('db.conflict');
      const ownerId = accountId + ':api';
      if (candidate) checkForm(deps, candidate.form, candidate.ref);
      deps.secrets.deleteOwned(tx, 'account', ownerId, caller.principal);
      if (candidate) {
        const refs = deps.secrets.claimForm(
          tx,
          candidate.form,
          { ownerKind: 'account', ownerId },
          { allowedOrigins: candidate.allowedOrigins },
        );
        if (refs.token !== candidate.ref || !credential.safeParse(refs).success) invalid();
        checkOwner(deps, ownerId, candidate.ref);
      }
      const apiScopes = [...new Set(candidate?.scopes)];
      tx.conn
        .prepare('update integration_accounts set api_secret_ref=?,api_scopes=? where id=?')
        .run(candidate?.ref ?? null, apiScopes.join(' '), accountId);
      return { value: { ok: true as const, apiScopes }, changeSeq: changed(deps, tx, id) };
    });
  }
  return { setApiCredential, requireApiScopes };
}
