import { isKodaError, KodaError } from '../../kernel';
import type { ExternalStart } from '../../runtimes';
import type { RunFacts } from '../runner/model-step';
import type { RoutedModel } from '../runner/ports';
import { requireRun } from '../runs/rows';
import { checked, request, sameTarget } from './authority';
import { key, type CliHost, type Instance } from './host';
import type { CliRequest, CliTarget } from './ports';
import { initialInstructions } from './prompt';

export interface Spec {
  input: CliRequest;
  target: CliTarget;
  model: ExternalStart['model'];
  instructions: string;
}
/** Whether this process can serve the next turn. Otherwise it is retired and replaced. */
export function reusable(s: Instance, { input, target, model, instructions }: Spec) {
  return (
    !s.close &&
    !s.compact &&
    (!s.lease || s.lease.valid()) &&
    sameTarget(s.target, target) &&
    s.input.modelId === input.modelId &&
    s.start.model.effort === model.effort &&
    s.start.permissionMode === target.mode &&
    s.start.instructions === instructions &&
    s.input.external === input.external &&
    (s.pid !== null || (s.caps.resume && s.handle?.externalId))
  );
}

async function nextSpec(host: CliHost, run: RunFacts, signal: AbortSignal, model: RoutedModel) {
  const { ctx, deps } = host;
  const input = request(ctx, deps, requireRun(ctx.db, run.runId), model);
  const facts = deps.context.runs.run(run.runId);
  if (!facts) throw new KodaError('runtime.ack_stale');
  return {
    input,
    target: checked(deps, input),
    model: { slug: facts.modelSlug, effort: model.effort },
    instructions: await initialInstructions(host, facts, signal),
  };
}

/**
 * Whether dispatch would retire a live process that nothing can resume. Its history must move to a
 * new session first (R4061). Both decisions use `reusable`, so they cannot disagree.
 */
export async function strandsHistory(
  host: CliHost,
  sessions: ReadonlyMap<string, Instance>,
  run: RunFacts,
  signal: AbortSignal,
  model: RoutedModel,
) {
  const s = sessions.get(key(run));
  if (!s || s.pid === null || s.live || s.caps.resume) return false;
  try {
    return !reusable(s, await nextSpec(host, run, signal, model));
  } catch (error) {
    // The turn itself reports a missing login or a refused policy.
    if (isKodaError(error)) return false;
    throw error;
  }
}
