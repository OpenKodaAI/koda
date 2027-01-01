import type { SecretMeta } from '@koda/contracts/entities/vault';
import type { InputOf } from '../../procedures';
import { maskKey } from '../../mask-key';
import { fail, fixtureId, optionalKey, record, result, str } from '../kernel';
import type { MockCredential } from '../providers-state';
import type { MockContext, MockHandlers } from './types';

/**
 * `secrets.list` and `secrets.reveal` (L03 §3, §5.3) for the provider keys of the web mock. The
 * mock never stores a typed key (the Secure Form keeps its hint only), and a provider reveal
 * answers the fixture key, a stable stand-in with the same
 * prefix and last four characters as the hint. There is no native dialog in a browser tab; the
 * desktop Core asks main for one (`os.confirm`) before it answers.
 */

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/** The vault entry id of a credential's key. */
export function secretIdOf(credentialId: string): `sec_${string}` {
  return fixtureId('sec', credentialId);
}

/** A stand-in key for a masked hint (`sk-ant-…4f2a` → `sk-ant-<32 chars>4f2a`). */
export function fixtureKey(masked: string): string {
  const [head = '', tail = ''] = masked.split('…');
  let seed = 0x811c9dc5;
  for (let index = 0; index < masked.length; index += 1) {
    seed ^= masked.charCodeAt(index);
    seed = Math.imul(seed, 0x01000193) >>> 0;
  }
  let middle = '';
  for (let index = 0; index < 32; index += 1) {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    middle += ALPHABET[seed % ALPHABET.length];
  }
  return `${head}${middle}${tail}`;
}

function keyed(ctx: MockContext): MockCredential[] {
  return ctx.state.providers.credentials.filter(
    (row) => row.kind === 'api-key' && row.masked !== null,
  );
}

export function secretRows(ctx: MockContext): SecretMeta[] {
  const rows = new Map(ctx.state.secrets);
  for (const credential of keyed(ctx)) {
    const id = secretIdOf(credential.id);
    if (rows.has(id)) continue;
    rows.set(id, {
      id,
      kind: 'api-key',
      label: credential.label,
      hint: credential.masked,
      ownerKind: 'provider',
      ownerId: credential.id,
      allowedOrigins: null,
      requestedByAgent: null,
      status: 'ok',
      revealable: true,
      allowOnHosts: false,
      expiresAt: null,
      lastUsedAt: null,
      updatedAt: new Date(ctx.kernel.startedAt).toISOString(),
      rev: 1,
    });
  }
  return [...rows.values()];
}

function requireSecret(ctx: MockContext, id: string) {
  const row = secretRows(ctx).find((candidate) => candidate.id === id);
  if (!row) fail('secret.not_found', id);
  return row;
}

function validLogin(value: string) {
  try {
    const fields = record(JSON.parse(value));
    const { username, password, totpSeed } = fields;
    return (
      Object.keys(fields).every((key) => ['username', 'password', 'totpSeed'].includes(key)) &&
      typeof username === 'string' &&
      username.length <= 1_024 &&
      typeof password === 'string' &&
      password.length > 0 &&
      password.length <= 16_384 &&
      (totpSeed === undefined ||
        (typeof totpSeed === 'string' && totpSeed.length > 0 && totpSeed.length <= 1_024))
    );
  } catch {
    return false;
  }
}

const REVEALABLE = new Set(['api-key', 'password', 'ssh-passphrase', 'env', 'webhook-secret']);

function hint(kind: string, value: string) {
  if ((kind !== 'api-key' && kind !== 'env') || value.length < 16) return null;
  const prefix = /^(ghp_|glpat-)/.exec(value)?.[0];
  if (prefix || value !== value.trim()) return `${prefix ?? ''}…${value.slice(-4)}`;
  return maskKey(value);
}

function setSecret(input: InputOf<'secrets.set'>, ctx: MockContext) {
  const { kind, value, label } = input;
  if (ctx.state.vault.state !== 'unlocked') fail('vault.unavailable');
  if (new TextEncoder().encode(value).length > 65_536) fail('secret.too_large');
  if ((input.ownerId === undefined) !== (input.ownerKind === undefined)) fail('rpc.invalid_input');
  if (kind === 'login' && (!input.allowedOrigins?.length || !validLogin(value)))
    fail('rpc.invalid_input');
  const old = input.id ? requireSecret(ctx, input.id) : null;
  if (old && input.expectedRev !== undefined && old.rev !== input.expectedRev) fail('db.conflict');
  const id = old?.id ?? ctx.kernel.newId('sec');
  const row: SecretMeta = {
    id,
    kind,
    label,
    hint: hint(kind, value),
    ownerId: input.ownerId ?? old?.ownerId ?? null,
    ownerKind: input.ownerKind ?? old?.ownerKind ?? null,
    allowedOrigins: input.allowedOrigins ?? old?.allowedOrigins ?? null,
    requestedByAgent: old?.requestedByAgent ?? null,
    status: 'ok',
    revealable: REVEALABLE.has(kind),
    allowOnHosts: kind === 'login' && (old?.allowOnHosts ?? false),
    expiresAt: null,
    lastUsedAt: old?.lastUsedAt ?? null,
    updatedAt: ctx.kernel.iso(),
    rev: (old?.rev ?? 0) + 1,
  };
  ctx.state.secrets.set(id, row);
  ctx.state.audit(old ? 'secret.updated' : 'secret.created', 'secret', id, { kind });
  return result({ ref: `secret://${id}`, hint: row.hint }, ctx.kernel.change('vault', id));
}

function revealable(ctx: MockContext, id: string) {
  const row = requireSecret(ctx, id);
  if (!row.revealable) fail('secret.not_revealable');
  if (ctx.state.vault.state !== 'unlocked') fail('vault.unavailable');
  return row;
}

export const secretRevealHandlers: MockHandlers = {
  'secrets.list': (input, ctx) => {
    const rows = secretRows(ctx)
      .filter((row) => input.ownerKind === undefined || row.ownerKind === input.ownerKind)
      .filter((row) => input.ownerId === undefined || row.ownerId === input.ownerId)
      .filter((row) => typeof input.cursor !== 'string' || row.id > input.cursor)
      .sort((a, b) => a.id.localeCompare(b.id));
    const items = rows.slice(0, 100);
    return { items, nextCursor: items.length < rows.length ? items.at(-1)?.id : null };
  },
  'secrets.set': (input, ctx) => setSecret(input as InputOf<'secrets.set'>, ctx),
  'secrets.delete': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'secrets.delete', () => {
      const { id, ownerKind, kind } = requireSecret(ctx, str(input, 'id'));
      if (ownerKind && ownerKind !== 'agent' && ownerKind !== 'workspace') fail('secret.in_use');
      ctx.state.secrets.delete(id);
      ctx.state.audit('secret.deleted', 'secret', id, { kind });
      return result({ ok: true }, ctx.kernel.change('vault', id, 'delete'));
    }),
  /** A browser tab has no window of the system, so the desktop Core asks and this one does not. */
  'secrets.setAllowOnHosts': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'secrets.setAllowOnHosts', () => {
      const row = requireSecret(ctx, str(input, 'id'));
      if (row.kind !== 'login') fail('secret.kind_not_host_allowed');
      const allowOnHosts = input.allow === true;
      if (row.allowOnHosts !== allowOnHosts) {
        ctx.state.secrets.set(row.id, { ...row, allowOnHosts, rev: row.rev + 1 });
        ctx.state.audit('secret.updated', 'secret', row.id, { kind: row.kind });
      }
      return result({ ok: true }, ctx.kernel.change('vault', row.id));
    }),
  'secrets.reveal': (input, ctx) => {
    const row = revealable(ctx, str(input, 'id'));
    if (row.ownerKind !== 'provider' || !row.hint) fail('core.no_host');
    ctx.state.audit('secret.revealed', 'secret', row.id);
    return result({ value: fixtureKey(row.hint) }, ctx.kernel.head);
  },
  'secrets.copy': (input, ctx) => {
    revealable(ctx, str(input, 'id'));
    fail('core.no_host');
  },
};
