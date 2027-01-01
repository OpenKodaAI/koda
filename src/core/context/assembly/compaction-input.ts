import { KodaError } from '../../kernel';
import type { AssemblerDeps } from './assembler';
import type { ContextRun, HistoryEntry } from '../ports';
import { decodeFrozen, type FrozenDoc } from './frozen';
import type { TurnOf } from './history';
import { historyOf, project } from './project';
import { refreshTools } from './sections';
import { familyOfBrand } from '../tokens/calibration';
import { sumOf } from '../tokens/categories';
import { pruneRows } from '../compaction/project';
import { withFiles } from './attachments';

export function compactionInput(deps: AssemblerDeps, turnOf: TurnOf) {
  async function inputFor(run: ContextRun, doc: FrozenDoc, ratio: number, signal?: AbortSignal) {
    const profile = deps.profiles.profileOf(run.modelId);
    if (!profile) throw new KodaError('model.unavailable');
    const all = await deps.messages.history(run.sessionId, run.agentId);
    const attachments = deps.resources?.attachments;
    const toolImage = deps.resources?.toolImage;
    const visible =
      (toolImage || attachments) && deps.compactions
        ? new Set(
            deps.compactions
              .project(run.sessionId, all, run.modelId)
              .entries.map((e) => e.messageId),
          )
        : undefined;
    const pruned =
      (toolImage || attachments) && deps.compactions
        ? new Set(pruneRows(deps, run.sessionId).map((p) => p.ref))
        : undefined;
    const entries = await withFiles(
      attachments,
      all,
      run,
      profile,
      signal,
      visible,
      pruned,
      toolImage,
    );
    const measure = {
      turn: (rows: readonly HistoryEntry[]) =>
        Math.round(ratio * sumOf(historyOf(deps, run, turnOf, rows, '').categories)),
      estimate: (rows: readonly HistoryEntry[], preamble: string | null) =>
        project(
          deps,
          doc,
          run,
          turnOf,
          rows,
          ratio,
          {
            entries: rows,
            preamble,
            providerOptions: undefined,
          },
          false,
        ),
    };
    return { entries, measure };
  }

  // Reuse the latest frozen prompt between turns without triggering a fresh retrieval or model call.
  async function prepare(sessionId: string, modelId: string, signal?: AbortSignal) {
    const id = deps.db.conn
      .prepare(
        "select run_id from session_events where session_id=? and type='turn.context' order by seq desc limit 1",
      )
      .pluck()
      .get(sessionId) as string | undefined;
    const previous = id ? deps.runs.run(id) : undefined;
    if (!previous) return { entries: await deps.messages.history(sessionId) };
    const run = { ...previous, modelId, ...deps.profiles.identity?.(modelId) };
    const ref = deps.turnContexts.forRun(run.runId);
    const bytes = ref && deps.turnContexts.read(ref.blobId);
    const sent = bytes && decodeFrozen(bytes);
    if (!sent) throw new KodaError('context.cancelled');
    const profile = deps.profiles.profileOf(modelId);
    if (!profile) throw new KodaError('model.unavailable');
    // The window of the next model decides which tools wait behind the search (R4853).
    const doc = refreshTools(
      sent,
      deps.tools.definitionsFor(
        run.runId,
        deps.guardrails.visibleClasses(run.runId),
        profile.contextWindow,
      ),
    );
    const ratio = deps.calibration.ratio(run.modelSlug, familyOfBrand(run.providerBrand));
    return inputFor(run, doc, ratio, signal);
  }

  return { inputFor, prepare };
}
