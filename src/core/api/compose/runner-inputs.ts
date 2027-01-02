import type { WriteTx } from '../../db';
import type { AgentForms } from '../../secrets';
import type { EngineRuns } from '../../engine';
import { isKodaError } from '../../kernel';
import type { AgentInputsService } from '../../tools';
import type { InputBlocks } from './input-blocks';
import type { Late } from './late';
import type { Kernel } from './types';

type InputKernel = Pick<Kernel, 'db' | 'logger'>;
interface InputDeps {
  runs: Late<EngineRuns>;
  limits: { enterRunning(runId: string): void; leaveRunning(runId: string): void };
  blocks: Late<InputBlocks>;
}

const FROM = {
  answered: new Set(['waiting_input', 'paused', 'interrupted']),
  input_expired: new Set(['waiting_input']),
} as const;

/**
 * Row 8 belongs in the request's transaction: both kinds of input release the slot and stop
 * the clock together. Answers and expiry settle after commit (rows 9, 10, 12b, 23 and 23a).
 * Steer and Stop own their transitions; a steer may already have returned the run to running.
 */
function inputLifecycle(k: InputKernel, deps: InputDeps, table: 'agent_inputs' | 'secure_forms') {
  const runOf = k.db.conn.prepare(`select run_id from ${table} where id = ?`).pluck();
  const status = k.db.conn.prepare('select status from runs where id = ?').pluck();
  // The turn of a CLI can wait for an approval and for an answer at once (L06 §4.1 row 9).
  const both = k.db.conn
    .prepare(
      "select 1 from runs where id = ? and runtime != 'native' and status = 'waiting_approval'",
    )
    .pluck();
  return {
    requested(tx: WriteTx, runId: string) {
      deps.runs.get().transitions.apply(runId, 'input_requested', 'system', {}, tx);
      tx.afterCommit(() => deps.limits.leaveRunning(runId));
    },
    settled(id: string, event: keyof typeof FROM | null) {
      if (!k.db.conn.open) return;
      const runId = runOf.get(id) as string | null | undefined;
      if (!runId) return;
      k.db.write((tx) => deps.blocks.get().close(tx, runId));
      const now = status.get(runId) as string | undefined;
      if (event && now && (FROM[event].has(now) || both.get(runId) === 1)) {
        try {
          deps.runs.get().transitions.apply(runId, event, 'system');
        } catch (error) {
          if (!isKodaError(error)) throw error;
          k.logger.warn('input outcome did not move the run', { runId, code: error.code });
        }
      }
      if (status.get(runId) === 'running') deps.limits.enterRunning(runId);
    },
  };
}

export function inputRunsOf(
  k: InputKernel,
  service: AgentInputsService,
  deps: InputDeps,
): AgentInputsService {
  const run = inputLifecycle(k, deps, 'agent_inputs');
  return {
    ...service,
    open(tx, request) {
      const opened = service.open(tx, request);
      run.requested(tx, request.runId);
      return opened;
    },
    async wait(id, signal) {
      const outcome = await service.wait(id, signal);
      run.settled(
        id,
        outcome.answered ? 'answered' : outcome.reason === 'expired' ? 'input_expired' : null,
      );
      return outcome;
    },
  };
}

export function agentFormRunsOf(k: InputKernel, forms: AgentForms, deps: InputDeps): AgentForms {
  const run = inputLifecycle(k, deps, 'secure_forms');
  return {
    ...forms,
    open(tx, request) {
      const opened = forms.open(tx, request);
      run.requested(tx, request.runId);
      return opened;
    },
    async wait(id, signal) {
      const outcome = await forms.wait(id, signal);
      // A dismissal via secrets.cancelRequested is a response. An abort belongs to the driver.
      run.settled(
        id,
        signal.aborted ? null : outcome.state === 'expired' ? 'input_expired' : 'answered',
      );
      return outcome;
    },
  };
}
