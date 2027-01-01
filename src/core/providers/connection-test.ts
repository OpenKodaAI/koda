import { brandInfo } from '@koda/contracts/providers/brands';
import type { KodaErrorData } from '@koda/contracts/errors';
import type { ModelProfile } from '@koda/contracts/entities/model';
import type { CredentialKind, ProviderBrand } from '@koda/contracts/entities/provider';
import type { Principal } from '@koda/contracts/principal';
import type { CommandResult } from '../db';
import { KodaError, isKodaError } from '../kernel';
import { effectiveBaseUrl, requireConnection } from './connections';
import { emitStored, providersChange, type ProvidersContext } from './context';
import type { NetTarget, ProbeResult } from './ports';
import { afterTest, outcomeOf, statusOf, watchStatus, type TestOutcome } from './status';
import { targetOf } from './sync';
import { checkBaseUrl } from './urls';
import { applyOpenRouterKey } from './usage-windows';
import { profileOf } from './views';

/**
 * `providers.test` (L04 §5.5, §4.1): never throws a provider error; the result carries it. A
 * stored credential moves by the §4.1 table; a draft (onboarding) changes nothing but remembers
 * its Secure Form when it passes, so the credential added from it counts as tested this boot.
 */

export type TestResult =
  { ok: true; latencyMs: number; models: number } | { ok: false; error: KodaErrorData };

/** `detail` is provider-net's redacted, size-capped body; capped again here (never rendered). */
const DETAIL_MAX = 2_048;

/** Whom the test asked, in the words of a person: the texts of a failure name it. */
interface Asked {
  provider: string;
  host?: string;
}

const hostOf = (baseUrl: string) => (URL.canParse(baseUrl) ? { host: new URL(baseUrl).host } : {});

function failure(error: unknown, asked?: Asked): { ok: false; error: KodaErrorData } {
  const k = isKodaError(error) ? error : new KodaError('provider.bad_response');
  const data = k.toJSON();
  if (asked) data.message = { ...data.message, params: { ...asked, ...data.message.params } };
  if (data.detail !== undefined) data.detail = data.detail.slice(0, DETAIL_MAX);
  return { ok: false, error: data };
}

async function probe(
  ctx: ProvidersContext,
  target: NetTarget,
  fallback: { slug: string; profile: ModelProfile } | undefined,
): Promise<ProbeResult> {
  const timeoutMs = ctx.settings.testTimeoutSeconds() * 1000;
  return ctx.net.probe(target, { timeoutMs, ...(fallback !== undefined ? { fallback } : {}) });
}

export interface DraftInput {
  brand: ProviderBrand;
  kind: CredentialKind;
  baseUrl?: string | undefined;
  secretFormId?: string | undefined;
}

function draftKeys(ctx: ProvidersContext, draft: DraftInput, clientId: string, baseUrl: string) {
  if (!draft.secretFormId) return [];
  const id = ctx.secrets.authorizeForm(draft.secretFormId, clientId, {
    kind: 'provider-credential',
    probe: true,
  });
  if (id) {
    const connection = requireConnection(ctx, id);
    const target = effectiveBaseUrl(connection);
    if (
      connection.brand !== draft.brand ||
      !target ||
      new URL(baseUrl).origin !== new URL(target).origin
    )
      throw new KodaError('secure_form.not_found');
  }
  return Object.values(ctx.secrets.peekForm(draft.secretFormId));
}

export async function testDraft(
  ctx: ProvidersContext,
  draft: DraftInput,
  clientId = 'in-process',
): Promise<TestResult> {
  const asked: Asked = { provider: brandInfo(draft.brand).name };
  try {
    if (draft.kind === 'cli') throw new KodaError('provider.subscription_unsupported');
    const raw = draft.baseUrl ?? brandInfo(draft.brand).defaultBaseUrl;
    if (raw === null) throw new KodaError('provider.invalid_url', { detail: 'missing' });
    const baseUrl = checkBaseUrl(ctx, raw).url;
    Object.assign(asked, hostOf(baseUrl));
    const refs = draftKeys(ctx, draft, clientId, baseUrl);
    const target: NetTarget = {
      connectionId: null,
      credentialId: null,
      brand: draft.brand,
      baseUrl,
      credentialKind: draft.kind,
      secret: refs[0] ?? null,
    };
    const result = await probe(ctx, target, undefined);
    if (draft.secretFormId !== undefined) ctx.boot.okForms.add(draft.secretFormId);
    return { ok: true, latencyMs: result.latencyMs, models: result.models };
  } catch (error) {
    return failure(error, asked);
  }
}

/** Tests a stored credential and records the outcome (L04 §4.1); `system` after a key save. */
export async function testCredential(
  ctx: ProvidersContext,
  credentialId: string,
  principal: Principal,
): Promise<CommandResult<TestResult>> {
  const cred = ctx.store.credential(credentialId);
  if (!cred)
    return { value: failure(new KodaError('provider.not_found')), changeSeq: ctx.feed.head() };
  if (cred.kind === 'cli') {
    if (ctx.cli) {
      const start = ctx.clock.now();
      try {
        const { signedIn, models } = await ctx.cli.probe(credentialId);
        const value: TestResult = signedIn
          ? { ok: true, latencyMs: ctx.clock.now() - start, models }
          : failure(new KodaError('provider.cli_signed_out'));
        if (value.ok && principal !== 'system') ctx.userTestPassed?.(credentialId);
        return { value, changeSeq: ctx.feed.head() };
      } catch (error) {
        return { value: failure(error), changeSeq: ctx.feed.head() };
      }
    }
    return {
      value: failure(new KodaError('provider.subscription_unsupported')),
      changeSeq: ctx.feed.head(),
    };
  }
  let result: TestResult;
  let probeResult: ProbeResult | undefined;
  let asked: Asked | undefined;
  try {
    const conn = requireConnection(ctx, cred.connection_id);
    const net = targetOf(ctx, conn);
    asked = { provider: conn.name, ...hostOf(net.baseUrl) };
    const target = {
      ...net,
      credentialId: cred.id,
      credentialKind: cred.kind,
      secret: cred.secret_id === null ? null : (`secret://${cred.secret_id}` as const),
    };
    // §5.5: the 1-token test's model is the first enabled one (the first the user typed).
    const first = ctx.store.models(conn.id).find((m) => m.enabled === 1);
    const fallback = first ? { slug: first.slug, profile: profileOf(first) } : undefined;
    probeResult = await probe(ctx, target, fallback);
    result = { ok: true, latencyMs: probeResult.latencyMs, models: probeResult.models };
  } catch (error) {
    result = failure(error, asked);
  }
  const outcome: TestOutcome = result.ok ? 'ok' : outcomeOf(result.error.code);
  const changeSeq = record(ctx, credentialId, outcome, result, principal);
  if (probeResult?.openRouterKey && changeSeq !== null) {
    applyOpenRouterKey(ctx, cred.id, probeResult.openRouterKey);
  }
  return { value: result, changeSeq: changeSeq ?? ctx.feed.head() };
}

/** A chat's 401 invalidates only the credential actually sent (L04 §4.1, §5.9). */
export function recordAuthFailure(ctx: ProvidersContext, credentialId: string): void {
  if (ctx.cli && ctx.store.credential(credentialId)?.kind === 'cli')
    return ctx.cli.expired(credentialId);
  record(
    ctx,
    credentialId,
    'auth',
    failure(new KodaError('provider.auth_failed')),
    'system',
    'call',
  );
}

/** Writes the §4.1 transition; `null` when the credential was removed meanwhile. */
function record(
  ctx: ProvidersContext,
  credentialId: string,
  outcome: TestOutcome,
  result: TestResult,
  principal: Principal,
  origin: 'test' | 'call' = 'test',
): number | null {
  const cred = ctx.store.credential(credentialId);
  if (!cred) return null;
  const local = cred.kind === 'local';
  if (local && origin === 'test') ctx.boot.localAnswered.set(cred.connection_id, result.ok);
  const status = watchStatus(ctx, cred.connection_id);
  const next = afterTest(cred.status, outcome);
  const now = ctx.clock.now();
  return ctx.db.write((tx) => {
    tx.conn
      .prepare(
        `update provider_credentials set status = ?, last_error = ?, last_tested_at = ?,
           latency_ms = coalesce(?, latency_ms), updated_at = ? where id = ?`,
      )
      .run(
        next,
        result.ok ? null : result.error.code,
        origin === 'test' ? now : cred.last_tested_at,
        result.ok ? result.latencyMs : null,
        now,
        cred.id,
      );
    if (result.ok) ctx.boot.okThisBoot.add(cred.id);
    // R99: a passing test may connect a connection first synced while it was not connected.
    if (result.ok && statusOf(ctx, cred.connection_id) === 'connected') {
      ctx.defaults.onModelsUsable(tx, cred.connection_id, principal);
    }
    const failed = next === 'error' || next === 'signed-out';
    if (failed && next !== cred.status && !result.ok) {
      emitStored(
        ctx,
        tx,
        'provider.credential_failed',
        principal,
        { providerId: cred.connection_id, credentialId: cred.id, code: result.error.code },
        { kind: 'provider', id: cred.connection_id },
      );
    }
    tx.afterCommit(() => status.settle());
    if (result.ok && principal !== 'system') {
      tx.afterCommit(() => ctx.userTestPassed?.(cred.id));
    }
    return ctx.feed.append(tx, [providersChange(cred.connection_id)]);
  });
}
