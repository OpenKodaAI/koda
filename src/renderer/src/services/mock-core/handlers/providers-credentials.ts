import { KodaError } from '@koda/contracts/errors';
import type { CredentialKind } from '@koda/contracts/entities/provider';
import { BRANDS } from '@koda/contracts/providers/brands';
import { fail, record, result, str } from '../kernel';
import { LIMITS, afterTest, applyTest, limitReached, pinnedAgents, unpin } from '../providers-ops';
import { assertKeyAllowed } from '../provider-urls';
import type { CredentialId, MockCredential } from '../providers-state';
import { addLogin, providerRuntime } from '../runtimes/credentials';
import { command, drop, sameName } from './providers-shared';
import type { MockContext, MockHandlers } from './types';

/** Claims a submitted Secure Form (L03 §5.4): only its hint and scripted outcome are kept. */
function claimForm(ctx: MockContext, formId: unknown) {
  const form = typeof formId === 'string' ? ctx.state.providers.forms.get(formId) : undefined;
  if (
    !form ||
    form.clientId !== ctx.clientId ||
    form.kind !== 'provider-credential' ||
    form.state !== 'submitted' ||
    form.claimed ||
    form.outcome === null
  )
    fail('secret.not_found', String(formId));
  form.claimed = true;
  return { hint: form.hint, outcome: form.outcome };
}

function addCredential(input: Record<string, unknown>, ctx: MockContext) {
  const providers = ctx.state.providers;
  const connection = providers.connection(input.connectionId);
  const kind = str(input, 'kind') as CredentialKind;
  if (kind === 'cli') {
    if (input.secretFormId !== undefined) fail('provider.subscription_unsupported');
    const runtime = providerRuntime(ctx, connection);
    const {
      value: { credentialId },
      changeSeq,
    } = addLogin(ctx, { runtime, isolated: true, label: str(input, 'label') }, connection.id);
    return result(
      providers.credentialView(providers.credential(credentialId), connection),
      changeSeq,
    );
  }
  if (!BRANDS[connection.brand].credentialKinds.includes(kind))
    fail('provider.subscription_unsupported', connection.brand);
  const existing = providers.credentialsOf(connection.id);
  if (existing.length >= LIMITS.credentials) limitReached('credentials');
  const label = str(input, 'label').trim();
  if (existing.some((row) => sameName(row.label, label))) fail('provider.label_taken');
  if (kind === 'api-key' && connection.baseUrl !== null) assertKeyAllowed(connection.baseUrl);
  const secret = kind === 'api-key' ? claimForm(ctx, input.secretFormId) : null;
  const credential: MockCredential = {
    id: ctx.kernel.newId('crd') as CredentialId,
    connectionId: connection.id,
    kind,
    label,
    masked: secret?.hint ?? null,
    status: 'untested',
    lastError: null,
    lastTestedAt: null,
    latencyMs: null,
    rotateOnLimit: false,
    plan: null,
    outcome: secret?.outcome ?? 'ok',
  };
  providers.credentials.push(credential);
  if (existing.length === 0) connection.defaultCredentialId = credential.id;
  // The answer is the saved row (`untested`); then the system test after a key save runs, as the
  // real Core's background task does (L04 §4.1), and a passing test of a connection never synced
  // starts its first sync (§5.4 "on connect") and fills null chat/coding defaults (§5.8).
  const view = providers.credentialView(credential, connection);
  applyTest(credential, credential.outcome, ctx.kernel.iso());
  afterTest(providers, credential, credential.outcome, ctx.kernel.now());
  return result(view, providers.touch(connection.id));
}

function updateCredential(input: Record<string, unknown>, ctx: MockContext) {
  const providers = ctx.state.providers;
  const credential = providers.credential(input.id);
  const connection = providers.connection(credential.connectionId);
  if (typeof input.label === 'string') {
    const label = input.label.trim();
    const others = providers.credentialsOf(connection.id).filter((row) => row !== credential);
    if (others.some((row) => sameName(row.label, label))) fail('provider.label_taken');
    credential.label = label;
  }
  if (typeof input.rotateOnLimit === 'boolean') credential.rotateOnLimit = input.rotateOnLimit;
  if (input.plan !== undefined) {
    const plan = record(input.plan);
    const monthly =
      plan.monthlyUsd === undefined ? (credential.plan?.monthlyUsd ?? null) : plan.monthlyUsd;
    if (monthly !== null && (typeof monthly !== 'number' || !(monthly >= 0 && monthly <= 10_000)))
      fail('provider.plan_invalid');
    const name = typeof plan.name === 'string' ? plan.name.trim() : (credential.plan?.name ?? '');
    credential.plan = { name, monthlyUsd: monthly, nameSource: 'user' };
  }
  return result(providers.credentialView(credential, connection), providers.touch(connection.id));
}

function setDefaultCredential(input: Record<string, unknown>, ctx: MockContext) {
  const providers = ctx.state.providers;
  const connection = providers.connection(input.connectionId);
  const credential = providers.credential(input.credentialId);
  if (credential.connectionId !== connection.id) fail('provider.not_found', credential.id);
  connection.defaultCredentialId = credential.id;
  return result(providers.providerView(connection), providers.touch(connection.id));
}

function removeCredential(input: Record<string, unknown>, ctx: MockContext) {
  const providers = ctx.state.providers;
  const credential = providers.credential(input.id);
  const pinned = pinnedAgents(ctx.state, [credential.id]);
  if (pinned.length > 0 && input.force !== true)
    throw new KodaError('provider.in_use', {
      params: { agents: pinned.map((a) => a.name).join(', ') },
    });
  const unpinnedAgents = unpin(ctx.state, [credential.id]);
  drop(providers.credentials, (row) => row.id === credential.id);
  const connection = providers.connection(credential.connectionId);
  // Removing the default promotes none (§5.2): the connection asks for a default credential.
  if (connection.defaultCredentialId === credential.id) connection.defaultCredentialId = null;
  return result({ ok: true, unpinnedAgents }, providers.touch(connection.id));
}

export const providerCredentialHandlers = {
  'providers.addCredential': command('providers.addCredential', addCredential),
  'providers.updateCredential': command('providers.updateCredential', updateCredential),
  'providers.setDefaultCredential': command('providers.setDefaultCredential', setDefaultCredential),
  'providers.removeCredential': command('providers.removeCredential', removeCredential),
} satisfies MockHandlers;
