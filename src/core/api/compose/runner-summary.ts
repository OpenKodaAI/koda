import type { Db } from '../../db';
import type { BudgetsService } from '../../guardrails';
import { KodaError } from '../../kernel';
import type { ProviderNet } from '../../provider-net';
import { summaryInputTokens } from '../../context';

type SummaryNetwork = Pick<ProviderNet, 'oneShot'>;

export function summaryNetwork(
  db: Db,
  budgets: Pick<BudgetsService, 'admit'>,
  net: SummaryNetwork,
): SummaryNetwork {
  const root = db.conn
    .prepare(
      "select coalesce(root_run_id,id) from runs where id=? and session_id=? and agent_id=? and status='running'",
    )
    .pluck();
  return {
    async oneShot(input) {
      const { agentId, sessionId, runId } = input.attribution ?? {};
      if (!agentId || !sessionId || input.purpose !== 'compaction')
        throw new KodaError('context.cancelled');
      const rootRunId = runId ? root.get(runId, sessionId, agentId) : null;
      if (runId && typeof rootRunId !== 'string') throw new KodaError('context.cancelled');
      const decision = await budgets.admit(
        {
          rootRunId: typeof rootRunId === 'string' ? rootRunId : null,
          agentId,
          modelId: input.modelId,
          inputTokens: summaryInputTokens(input.system ?? '', input.prompt),
          maxOutputTokens: input.maxOutputTokens,
        },
        input.signal,
      );
      if (decision.kind === 'cut') throw new KodaError('context.cancelled');
      if (decision.kind !== 'ok')
        throw new KodaError('context.budget_paused', {
          params: { scope: decision.kind === 'approval' ? 'run' : decision.scope },
        });
      const { maxOutputTokens, settle } = decision;
      try {
        return await net.oneShot({
          ...input,
          maxOutputTokens,
          settle,
          attribution: {
            ...input.attribution,
            ...(typeof rootRunId === 'string' ? { rootRunId } : {}),
          },
        });
      } finally {
        settle();
      }
    },
  };
}
