import type { ModelKind } from '@koda/contracts/entities/model';
import type {
  CredentialKind,
  CredentialView,
  ModelView,
  PlanInput,
  ProviderBrand,
  ProviderView,
  UsageWindowView,
} from '@koda/contracts/entities/provider';
import type { Principal } from '@koda/contracts/principal';
import type { CommandResult } from '../db';
import { KodaError } from '../kernel';
import {
  addConnection,
  removeConnection,
  requireConnection,
  updateConnection,
} from './connections';
import { testCredential, testDraft, type TestResult } from './connection-test';
import type { ProvidersContext } from './context';
import {
  addCredential,
  removeCredential,
  setDefaultCredential,
  updateCredential,
} from './credentials';
import { discoverLocal, type Found } from './discovery';
import { listModels, setModelEnabled } from './models';
import { pullModel, pullProgress, type PullControl, type PullFrame } from './pull';
import { syncModels, targetOf, type SyncCounts } from './sync';
import { applyOpenRouterKey, cliUsage, windowsOf } from './usage-windows';
import { credentialView, providerView } from './views';

/**
 * The RPC facade (`routes/providers.ts` `ProvidersFacade`): 16 procedures of package B. Inputs
 * arrive parsed by the contract; the principal comes from the channel (L01 §5.9).
 */

type Ctx = { principal: Principal; clientId?: string };
type Removed = CommandResult<{ ok: true; unpinnedAgents: string[] }>;

export interface ProvidersModuleFacade {
  list(input: Record<string, never>, c: Ctx): ProviderView[];
  models(
    input: {
      connectionId?: string | undefined;
      enabledOnly?: boolean | undefined;
      kind: ModelKind;
    },
    c: Ctx,
  ): ModelView[];
  addConnection(
    input: {
      kind: 'catalog' | 'custom' | 'local' | 'acp';
      brand?: ProviderBrand | undefined;
      name: string;
      baseUrl?: string | undefined;
    },
    c: Ctx,
  ): CommandResult<ProviderView>;
  updateConnection(
    input: {
      id: string;
      name?: string | undefined;
      baseUrl?: string | null | undefined;
      enabled?: boolean | undefined;
      maxInFlight?: number | undefined;
      maxConcurrentRuns?: number | null | undefined;
    },
    c: Ctx,
  ): CommandResult<ProviderView>;
  removeConnection(input: { id: string; force?: boolean | undefined }, c: Ctx): Removed;
  addCredential(
    input: {
      connectionId: string;
      kind: CredentialKind;
      label: string;
      secretFormId?: string | undefined;
    },
    c: Ctx,
  ): CommandResult<CredentialView>;
  updateCredential(
    input: {
      id: string;
      label?: string | undefined;
      rotateOnLimit?: boolean | undefined;
      plan?: PlanInput | undefined;
    },
    c: Ctx,
  ): CommandResult<CredentialView>;
  setDefaultCredential(
    input: { connectionId: string; credentialId: string },
    c: Ctx,
  ): CommandResult<ProviderView>;
  removeCredential(input: { id: string; force?: boolean | undefined }, c: Ctx): Removed;
  test(
    input:
      | { credentialId: string }
      | {
          draft: {
            brand: ProviderBrand;
            kind: CredentialKind;
            baseUrl?: string | undefined;
            secretFormId?: string | undefined;
          };
        },
    c: Ctx,
  ): Promise<CommandResult<TestResult>>;
  syncModels(input: { connectionId: string }, c: Ctx): Promise<CommandResult<SyncCounts>>;
  setModelEnabled(input: { modelId: string; enabled: boolean }, c: Ctx): CommandResult<ModelView>;
  discoverLocal(input: object, c: Ctx): Promise<CommandResult<{ found: Found[] }>>;
  pullModel(
    input: { connectionId: string; slug: string },
    c: Ctx,
  ): CommandResult<{ jobId: string }>;
  pullProgress(jobId: string, signal: AbortSignal | undefined): AsyncGenerator<PullFrame>;
  cancelPull(input: { jobId: string }, c: Ctx): CommandResult<{ ok: true }>;
  refreshUsage(input: { connectionId: string }, c: Ctx): Promise<CommandResult<UsageWindowView[]>>;
}

function viewOf(ctx: ProvidersContext, id: string): ProviderView {
  return providerView(ctx, requireConnection(ctx, id));
}

/** After a passing test: a connection never synced gets its first sync (L04 §5.4 "on connect"). */
function afterTest(ctx: ProvidersContext, credentialId: string, result: TestResult): void {
  if (!result.ok) return;
  const cred = ctx.store.credential(credentialId);
  const conn = cred ? ctx.store.connection(cred.connection_id) : undefined;
  if (!conn || conn.models_synced_at !== null || conn.default_credential_id !== credentialId)
    return;
  ctx.background(() => syncModels(ctx, conn.id, 'system'));
}

export function createFacade(ctx: ProvidersContext, pulls: PullControl): ProvidersModuleFacade {
  return {
    list: () => ctx.store.connections().map((row) => providerView(ctx, row)),
    models: (input) => listModels(ctx, input),
    addConnection(input) {
      const out = addConnection(ctx, input);
      return { value: viewOf(ctx, out.value), changeSeq: out.changeSeq };
    },
    updateConnection(input) {
      const out = updateConnection(ctx, input);
      return { value: viewOf(ctx, out.value), changeSeq: out.changeSeq };
    },
    removeConnection: (input, c) => removeConnection(ctx, input, c.principal),
    addCredential(input, c) {
      if (input.secretFormId)
        ctx.secrets.authorizeForm(input.secretFormId, c.clientId ?? 'in-process', {
          kind: 'provider-credential',
          id: input.connectionId,
        });
      const out = addCredential(ctx, input);
      const row = out.value;
      const conn = requireConnection(ctx, row.connection_id);
      // The system test after a key save (L04 §4.1 triggers); its result lands on `providers`.
      ctx.background(async () => {
        const tested = await testCredential(ctx, row.id, 'system');
        afterTest(ctx, row.id, tested.value);
      });
      return {
        value: credentialView(ctx, row, conn.default_credential_id),
        changeSeq: out.changeSeq,
      };
    },
    updateCredential(input) {
      const out = updateCredential(ctx, input);
      const conn = requireConnection(ctx, out.value.connection_id);
      return {
        value: credentialView(ctx, out.value, conn.default_credential_id),
        changeSeq: out.changeSeq,
      };
    },
    setDefaultCredential(input) {
      const out = setDefaultCredential(ctx, input);
      return { value: viewOf(ctx, out.value), changeSeq: out.changeSeq };
    },
    removeCredential: (input, c) => removeCredential(ctx, input, c.principal),
    async test(input, c) {
      if ('draft' in input)
        return { value: await testDraft(ctx, input.draft, c.clientId), changeSeq: ctx.feed.head() };
      const out = await testCredential(ctx, input.credentialId, c.principal);
      afterTest(ctx, input.credentialId, out.value);
      return out;
    },
    syncModels: (input, c) => syncModels(ctx, input.connectionId, c.principal),
    setModelEnabled: (input, c) => setModelEnabled(ctx, input, c.principal),
    discoverLocal: () => discoverLocal(ctx),
    pullModel: (input) => pullModel(ctx, input),
    pullProgress: (jobId, signal) => pullProgress(ctx, jobId, signal),
    /** L04 §5.7: a queued or running pull stops; its stream ends `cancelled`. */
    cancelPull({ jobId }) {
      if (!pulls.cancel(jobId)) throw new KodaError('rpc.not_found', { params: { jobId } });
      return { value: { ok: true }, changeSeq: ctx.feed.head() };
    },
    /**
     * L04 §5.11 "Refresh": only sources that answer on request help (M2: OpenRouter). A failure
     * keeps what is known (unknown stays unknown) and is logged, not thrown.
     */
    async refreshUsage(input) {
      const row = requireConnection(ctx, input.connectionId);
      const credentialId = row.default_credential_id;
      if (credentialId === null) return { value: [], changeSeq: ctx.feed.head() };
      if (ctx.cli && ctx.store.credential(credentialId)?.runtime === 'codex') {
        const windows = await ctx.cli.quota(credentialId).catch(() => []);
        cliUsage(ctx, credentialId, windows);
      }
      if (row.brand === 'openrouter') {
        try {
          applyOpenRouterKey(ctx, credentialId, await ctx.net.openRouterKey(targetOf(ctx, row)));
        } catch (error) {
          if (!(error instanceof KodaError)) throw error;
          ctx.logger.warn('openrouter usage not refreshed', { code: error.code });
        }
      }
      return { value: windowsOf(ctx, credentialId), changeSeq: ctx.feed.head() };
    },
  };
}
