import type { RunView } from '@koda/contracts/entities/session';
import type { TodayUsage, UsageSource } from '@koda/contracts/entities/usage';
import { computeCost, ZERO_COUNTS } from '@koda/contracts/lib/usage-cost';
import type { MockKernel } from '../kernel';
import type { MockModel } from '../providers-state';
import type { MockSeedName } from '../seed';
import type { MockState } from '../state';
import { buildFixture, type FixtureSession } from '../usage/fixture';
import { dayStart, within } from '../usage/periods';
import { groupRows, tallyOf, type LedgerRow } from '../usage/rows';
import { selectedCredential } from './credential-holds';
import type { ScriptTurn } from './scripts';

type Counts = NonNullable<ScriptTurn['usage']>;

/**
 * The usage ledger of the mock Core: the history of the demo and one row for each scripted call at
 * its current price (L21 §5.3). A later price override is prospective.
 */
export class MockUsage {
  private readonly recorded: LedgerRow[] = [];
  private history: { rows: LedgerRow[]; sessions: FixtureSession[] } | undefined;

  constructor(
    private readonly state: MockState,
    private readonly kernel: MockKernel,
    private readonly seed: MockSeedName,
  ) {}

  private fixture() {
    this.history ??=
      this.seed === 'empty'
        ? { rows: [], sessions: [] }
        : buildFixture(this.state, this.kernel.startedAt);
    return this.history;
  }

  /** Oldest first. */
  rows(): LedgerRow[] {
    return [...this.fixture().rows, ...this.recorded];
  }

  sessions(): readonly FixtureSession[] {
    return this.fixture().sessions;
  }

  private source(model: MockModel | undefined, agentId: string): UsageSource {
    if (!model) return 'api';
    const kind = selectedCredential(this.state, agentId, model.connectionId)?.kind;
    if (kind === 'local' || model.profile.tier === 'local') return 'local';
    return kind === 'cli' ? 'subscription' : 'api';
  }

  private cost(model: MockModel | undefined, source: UsageSource, usage: Counts, tokens: number) {
    if (source === 'local') return 0;
    if (usage.costUsd !== undefined) {
      const micro = Math.round(usage.costUsd * 1_000_000);
      return Number.isSafeInteger(micro) ? micro : null;
    }
    // A provider rejection before any response has a known cost even without a rule.
    if (tokens === 0 && !usage.estimated) return 0;
    const rule = model && this.state.providers.currentPrice(model);
    if (!rule) return null;
    const counts = {
      ...ZERO_COUNTS,
      input: usage.input,
      output: usage.output,
      cacheRead: usage.cacheRead ?? 0,
      cacheWrite5m: usage.cacheWrite ?? 0,
    };
    return computeCost(counts, {}, rule).micro;
  }

  record(run: RunView, stepId: string, usage: ScriptTurn['usage']): void {
    if (!usage) return;
    const { modelId, agentId, runtime } = run;
    const model = this.state.providers.models.find((row) => row.id === modelId);
    const { input, output, cacheRead = 0, cacheWrite = 0 } = usage;
    const source = this.source(model, agentId);
    const tree = this.state.conversations.get(run.conversationId)?.worktreeId;
    this.recorded.push({
      id: this.kernel.newId('use'),
      at: this.kernel.now(),
      purpose: 'chat',
      runtime,
      source,
      providerId: model?.connectionId ?? null,
      modelId,
      modelLabel: model?.profile.name ?? modelId.split(':').pop() ?? modelId,
      agentId,
      projectId: tree ? this.projectOf(tree) : null,
      sessionId: run.sessionId,
      runId: run.id,
      stepId: stepId as LedgerRow['stepId'],
      calls: runtime === 'native' ? 1 : null,
      input,
      output,
      cacheRead,
      cacheWrite,
      estimated: usage.estimated === true,
      micro: this.cost(model, source, usage, input + output + cacheRead + cacheWrite),
    });
  }

  private projectOf(worktreeId: string): string | null {
    for (const repo of this.state.code.repos.values())
      if (repo.worktrees.some((tree) => tree.id === worktreeId)) return repo.id;
    return null;
  }

  today(): TodayUsage {
    const now = this.kernel.now();
    const rows = within(this.rows(), { from: dayStart(now), to: dayStart(now, 1) });
    const total = tallyOf(rows);
    const top = [...groupRows(rows, (row) => row.modelId)]
      .map(([modelId, own]) => ({ modelId, label: own[0]?.modelLabel ?? '', tally: tallyOf(own) }))
      .sort((a, b) => b.tally.tokens - a.tally.tokens || a.modelId.localeCompare(b.modelId))
      .slice(0, 3)
      .map(({ modelId, label, tally }) => ({
        modelId,
        label,
        tokens: tally.tokens,
        billedMicro: tally.billed,
        equivalentMicro: tally.equivalent,
        share: total.tokens > 0 ? tally.tokens / total.tokens : 0,
      }));
    return {
      inputTokens: total.input,
      outputTokens: total.output,
      cachedTokens: total.cached,
      tokens: total.tokens,
      requests: total.requests,
      cliTurns: total.cliTurns,
      billedMicro: total.billed,
      equivalentMicro: total.equivalent,
      unpricedRequests: total.unpriced,
      estimatedRequests: total.estimated,
      topModels: top,
    };
  }
}
