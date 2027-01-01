import { observe } from '../runtimes/credentials';
import { KodaError } from '@koda/contracts/errors';
import type { ProviderBrand } from '@koda/contracts/entities/provider';
import { BRANDS } from '@koda/contracts/providers/brands';
import { fail, optionalKey, record, result, str } from '../kernel';
import { MOCK_TEST_LATENCY_MS, afterTest, applyTest, syncConnection } from '../providers-ops';
import type { ScriptedOutcome } from '../providers-state';
import { listedCount } from './providers';
import type { MockContext, MockHandlers } from './types';

/** Mock clock steps between two `providers.pullProgress` frames. */
export const MOCK_PULL_STEP_MS = 400;
const PULL_BYTES = 4_000_000_000;

type TestResult =
  | { ok: true; latencyMs: number; models: number }
  | { ok: false; error: ReturnType<KodaError['toJSON']> };

/** A scripted outcome as `providers.test` reports it (L04 §5.5, §6): never thrown. */
function outcomeResult(
  ctx: MockContext,
  brand: ProviderBrand,
  outcome: ScriptedOutcome,
): TestResult {
  const provider = BRANDS[brand].name;
  if (outcome === 'auth')
    return {
      ok: false,
      error: new KodaError('provider.auth_failed', { params: { provider } }).toJSON(),
    };
  if (outcome === 'timeout')
    return {
      ok: false,
      error: new KodaError('provider.timeout', { params: { provider } }).toJSON(),
    };
  return { ok: true, latencyMs: MOCK_TEST_LATENCY_MS, models: listedCount(ctx, brand) };
}

function test(input: Record<string, unknown>, ctx: MockContext) {
  const providers = ctx.state.providers;
  if (typeof input.credentialId === 'string') {
    const credential = providers.credential(input.credentialId);
    const connection = providers.connection(credential.connectionId);
    if (credential.login) {
      const { value, changeSeq } = observe(ctx, credential.id);
      return result(
        value.signedIn
          ? { ok: true, latencyMs: MOCK_TEST_LATENCY_MS, models: value.models }
          : { ok: false, error: new KodaError('provider.cli_signed_out').toJSON() },
        changeSeq,
      );
    }
    applyTest(credential, credential.outcome, ctx.kernel.iso());
    afterTest(providers, credential, credential.outcome, ctx.kernel.now());
    const value = outcomeResult(ctx, connection.brand, credential.outcome);
    if (value.ok) ctx.sim.runs.credentials.tested(credential.id);
    return result(value, providers.touch(connection.id));
  }
  const draft = record(input.draft);
  const brand = str(draft, 'brand') as ProviderBrand;
  if (!(brand in BRANDS)) fail('rpc.invalid_input', 'brand');
  let outcome: ScriptedOutcome = 'ok';
  if (typeof draft.secretFormId === 'string') {
    // A peek: the form stays claimable by `addCredential` after an `ok` (L26 §5.9 row 2).
    const form = providers.forms.get(draft.secretFormId);
    if (
      !form ||
      form.clientId !== ctx.clientId ||
      form.kind !== 'provider-credential' ||
      form.state !== 'submitted' ||
      form.outcome === null
    )
      return result(
        { ok: false, error: new KodaError('secret.not_found').toJSON() },
        ctx.kernel.head,
      );
    outcome = form.outcome;
  }
  // A seeded local brand answers only while its server runs (the demo seed's Ollama, §5.7).
  if (draft.kind === 'local' && brand !== 'custom') {
    if (!providers.localServers.some((server) => server.brand === brand))
      return result(
        { ok: false, error: new KodaError('provider.local_unreachable').toJSON() },
        ctx.kernel.head,
      );
  }
  return result(outcomeResult(ctx, brand, outcome), ctx.kernel.head);
}

function syncModels(input: Record<string, unknown>, ctx: MockContext) {
  const providers = ctx.state.providers;
  const connection = providers.connection(input.connectionId);
  const counts = syncConnection(providers, connection, ctx.kernel.now());
  const changed = counts.added + counts.removed + counts.updated > 0;
  // §5.4 step 5: a second identical sync emits no change.
  return result(counts, changed ? providers.touch(connection.id) : ctx.kernel.head);
}

interface PullJob {
  connectionId: string;
  slug: string;
  startedAt: number;
  cancelled: boolean;
}

const pulls = new WeakMap<MockContext['state'], Map<string, PullJob>>();

function jobsOf(ctx: MockContext): Map<string, PullJob> {
  let jobs = pulls.get(ctx.state);
  if (!jobs) {
    jobs = new Map();
    pulls.set(ctx.state, jobs);
  }
  return jobs;
}

function pullModel(input: Record<string, unknown>, ctx: MockContext) {
  const providers = ctx.state.providers;
  const connection = providers.connection(input.connectionId);
  // As the real Core: an Ollama connection whose default credential is `local` (L04 §3, §5.7).
  const credential = connection.defaultCredentialId
    ? providers.credentials.find((row) => row.id === connection.defaultCredentialId)
    : undefined;
  if (connection.brand !== 'ollama' || credential?.kind !== 'local') fail('provider.not_local');
  const slug = str(input, 'slug').trim();
  const jobId = ctx.kernel.newId('job');
  jobsOf(ctx).set(jobId, {
    connectionId: connection.id,
    slug,
    startedAt: ctx.kernel.now(),
    cancelled: false,
  });
  return result({ jobId }, ctx.kernel.head);
}

/** Waits `ms` on the mock's timers (the e2e fake clock when one is installed). */
function wait(ctx: MockContext, ms: number): Promise<void> {
  return new Promise((resolve) => ctx.kernel.timers.setTimeout(resolve, ms));
}

/** Three progress snapshots on the mock clock, then `done`, a sync, and `end` (§3 R-a). */
async function* pullProgress(input: Record<string, unknown>, ctx: MockContext) {
  const jobId = str(input, 'jobId');
  const job = jobsOf(ctx).get(jobId);
  if (!job) fail('rpc.not_found', jobId);
  for (let step = 1; step <= 3; step += 1) {
    await wait(ctx, MOCK_PULL_STEP_MS);
    if (job.cancelled) {
      jobsOf(ctx).delete(jobId);
      yield {
        type: 'snapshot' as const,
        cursor: step,
        value: {
          status: 'cancelled' as const,
          completedBytes: (PULL_BYTES * (step - 1)) / 4,
          totalBytes: PULL_BYTES,
        },
      };
      yield { type: 'end' as const, reason: 'completed' as const };
      return;
    }
    yield {
      type: 'snapshot' as const,
      cursor: step,
      value: {
        status: 'running' as const,
        completedBytes: (PULL_BYTES * step) / 4,
        totalBytes: PULL_BYTES,
      },
    };
  }
  const providers = ctx.state.providers;
  const connection = providers.connection(job.connectionId);
  const server = providers.localServers.find((row) => row.brand === connection.brand);
  if (server && !server.slugs.includes(job.slug)) server.slugs.push(job.slug);
  syncConnection(providers, connection, ctx.kernel.now());
  const model = providers.models.find((row) => row.id === `${connection.id}:${job.slug}`);
  if (model) model.enabled = true;
  providers.touch(connection.id);
  jobsOf(ctx).delete(jobId);
  yield {
    type: 'snapshot' as const,
    cursor: 4,
    value: { status: 'done' as const, completedBytes: PULL_BYTES, totalBytes: PULL_BYTES },
  };
  yield { type: 'end' as const, reason: 'completed' as const };
}

const command =
  (path: string, run: (input: Record<string, unknown>, ctx: MockContext) => unknown) =>
  (input: Record<string, unknown>, ctx: MockContext) =>
    ctx.kernel.once(optionalKey(input), path, () => run(input, ctx));

export const providerTestHandlers: MockHandlers = {
  'providers.test': command('providers.test', test),
  'providers.syncModels': command('providers.syncModels', syncModels),
  'providers.pullModel': command('providers.pullModel', pullModel),
  'providers.pullProgress': (input, ctx) => pullProgress(input, ctx),
  'providers.cancelPull': command('providers.cancelPull', (input, ctx) => {
    // As the Core: a live pull only; the stream sees the flag at its next step.
    const job = jobsOf(ctx).get(str(input, 'jobId'));
    if (!job || job.cancelled) fail('rpc.not_found', str(input, 'jobId'));
    job.cancelled = true;
    return result({ ok: true }, ctx.kernel.head);
  }),
};
