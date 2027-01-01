import type { EffectiveMode } from '@koda/contracts/entities/guardrails';
import { minMode } from '../../guardrails';
import { isUser } from './context';
import type { Writer } from './ports';

/** The `origin_*` columns of a task (L17 §5.13). */
export interface Provenance {
  origin_source: 'owner' | 'agent';
  origin_run_id: string | null;
  origin_root_run_id: string | null;
  origin_tainted: number;
  origin_mode_cap: EffectiveMode | null;
  chain_depth: number;
}

export const OWNER: Provenance = {
  origin_source: 'owner',
  origin_run_id: null,
  origin_root_run_id: null,
  origin_tainted: 0,
  origin_mode_cap: null,
  chain_depth: 0,
};

/** What was written. `text`: words that reach later runs but do not decide who asked. */
export type ProvenanceWrite =
  | { kind: 'instruction'; taskId: string | null; onlyAssignee: boolean }
  | { kind: 'text' }
  | { kind: 'import' }
  | { kind: 'sync' };

/** A task row passes as its own provenance, so only these columns may come back. */
const columnsOf = (from: Provenance): Provenance => ({
  origin_source: from.origin_source,
  origin_run_id: from.origin_run_id,
  origin_root_run_id: from.origin_root_run_id,
  origin_tainted: from.origin_tainted,
  origin_mode_cap: from.origin_mode_cap,
  chain_depth: from.chain_depth,
});

const cap = (current: EffectiveMode | null, mode: EffectiveMode): EffectiveMode =>
  current === null ? mode : minMode(current, mode);

/**
 * The provenance of a task after a write; `current` is null for a new task. Nothing here clears
 * taint, widens the cap or lowers the depth, and a person's edit changes nothing: the words of an
 * agent may still be in the task (L17 §5.13).
 */
export function provenanceAfter(
  current: Provenance | null,
  writer: Writer,
  write: ProvenanceWrite,
): Provenance {
  const base = columnsOf(current ?? OWNER);
  if (write.kind === 'import' || write.kind === 'sync') {
    return {
      ...base,
      origin_tainted: 1,
      origin_mode_cap: cap(base.origin_mode_cap, 'auto-edit'),
    };
  }
  const { run } = writer;
  if (!run || isUser(writer)) return base;
  const tainted = run.tainted ? 1 : base.origin_tainted;
  if (write.kind === 'text') return { ...base, origin_tainted: tainted };
  // The lead decides for the person who asked, so its choice of agent leaves no mark (R55).
  if (write.onlyAssignee && write.taskId !== null && run.routesTaskId === write.taskId) return base;
  return {
    origin_source: 'agent',
    origin_run_id: run.runId,
    origin_root_run_id: run.rootRunId,
    origin_tainted: tainted,
    origin_mode_cap: cap(base.origin_mode_cap, run.mode),
    chain_depth: Math.max(base.chain_depth, run.chainDepth + 1),
  };
}
