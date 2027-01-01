import { requireRun } from '../runs/rows';
import { firstTool } from './directive';
import { KodaError } from '../../kernel';
import { modelStep, type RunFacts, type StepControl, type StepOutcome } from './model-step';
import { noteCredentialLimit, preventCliReplay } from './failure';
import { fallbackBlocked } from './model-notice';
import type { RoutedModel, RunnerRouting } from './ports';
import { fallback, type Deps, type Failed, type Moving, type Next } from './model-fallback';

/** L04 §5.9. The retry policy has already handled backoff before we see these failures. */
const TRIGGERS: ReadonlySet<string> = new Set([
  'provider.usage_limit',
  'provider.rate_limited',
  'provider.billing',
  'provider.auth_failed',
  'provider.cli_signed_out',
  'provider.timeout',
  'provider.overloaded',
  'provider.model_unavailable',
  'model.unavailable',
]);

/** A released usage hold is an explicit Retry or a successful credential test (L06 row 30a). */
function retryingHold(d: Deps, runId: string) {
  return (
    d.ctx.db.conn
      .prepare(
        `select json_extract(payload,'$.holdReason')
    from session_events where type='run.state_changed' and run_id=? and json_extract(payload,'$.to')='held'
    order by seq desc limit 1`,
      )
      .pluck()
      .get(runId) === 'usage-limit'
  );
}

function cooling(
  d: Deps,
  routing: RunnerRouting,
  run: RunFacts,
  model: RoutedModel,
): Moving | null {
  if (model.cooldownUntil === null || retryingHold(d, run.runId)) return null;
  return (
    fallback(d, routing, run, model, { code: 'cooldown', resetAt: model.cooldownUntil }) ?? {
      kind: 'failed',
      error: new KodaError('provider.rate_limited'),
      resetAt: model.cooldownUntil,
    }
  );
}

function isCliLoginFailure(model: RoutedModel, code: string) {
  return (
    (model.runtime ?? 'native') !== 'native' &&
    (code === 'provider.auth_failed' || code === 'provider.cli_signed_out')
  );
}

function loginFailed(
  d: Deps,
  routing: RunnerRouting,
  run: RunFacts,
  model: RoutedModel,
  outcome: Failed,
): Moving {
  const code = outcome.error.code;
  // The selected account can be local while the actual login belongs to a remote host.
  const credential = outcome.cliAttempt?.credentialId ?? d.ctx.cli?.credential(run);
  const permitted = routing.permitted(run.runId, run.agentId, model);
  if (credential) routing.rejectCredential(credential);
  const stop = preventCliReplay(d.ctx.db, run.runId, outcome);
  if (stop) return stop;
  if (permitted) {
    const move = fallback(d, routing, run, model, { code, resetAt: null }, outcome.discardPartial);
    if (move) return move;
  }
  d.transitions.apply(run.runId, 'condition', 'system', {
    holdReason: 'runtime-unavailable',
    errorCode: code,
  });
  return { kind: 'gated' };
}

function afterFailure(
  d: Deps,
  routing: RunnerRouting,
  run: RunFacts,
  model: RoutedModel,
  outcome: Failed,
  unavailable: Set<string>,
): Moving {
  const code = outcome.error.code;
  if (isCliLoginFailure(model, code)) {
    return loginFailed(d, routing, run, model, outcome);
  }
  if (code === 'provider.auth_failed') routing.rejectCredential(model.credentialId);
  const resetAt = noteCredentialLimit(routing, model, outcome);
  const stop = preventCliReplay(d.ctx.db, run.runId, outcome);
  if (stop) return stop;
  if (!routing.permitted(run.runId, run.agentId, model)) {
    d.ctx.db.write((tx) => fallbackBlocked(d.ctx, tx, run, run.modelId, 'crossing'));
    return outcome;
  }
  if (code !== 'provider.model_unavailable' && code !== 'model.unavailable') {
    unavailable.add(model.credentialId);
    const next = routing.select(run, unavailable);
    if (
      next?.cooldownUntil === null &&
      next.runtime === model.runtime &&
      (model.runtime ?? 'native') === 'native'
    ) {
      if (outcome.discardPartial) d.ctx.db.write(outcome.discardPartial);
      return { kind: 'switch', modelId: run.modelId };
    }
  }
  unavailable.clear();
  return fallback(d, routing, run, model, { code, resetAt }, outcome.discardPartial) ?? outcome;
}

/** Failed credentials are local to this dispatch and model. Another model may share a key. */
export function createRoutedStep(d: Deps) {
  let initial = true;
  async function next(
    run: RunFacts,
    messageId: string,
    control: StepControl,
  ): Promise<StepOutcome> {
    const runtime = requireRun(d.ctx.db, run.runId).runtime;
    if (initial) {
      initial = false;
      const command = firstTool(d.ctx, run);
      if (command) {
        if (
          runtime !== 'native' &&
          command.toolName === 'load_skill' &&
          !d.ctx.cli?.verifyRun(run.runId, control.model)?.skillsSynced
        )
          throw new KodaError('skill.not_available');
        return { kind: 'calls', initial: true, calls: [command] };
      }
    }
    if (runtime !== 'native') {
      if (!d.ctx.cli || !control.model)
        return { kind: 'failed', error: new KodaError('runtime.not_installed'), resetAt: null };
      return d.ctx.cli.step(run, messageId, control, control.model, d.ports);
    }
    return modelStep(d, run, messageId, control);
  }
  const routing = d.ports.routing;
  const unavailable = new Set<string>();
  return async (run: RunFacts, messageId: string, control: StepControl): Promise<Next> => {
    if (!routing) return next(run, messageId, control);
    const model = routing.select(run, unavailable);
    if (!model) return { kind: 'failed', error: new KodaError('model.unavailable'), resetAt: null };
    if ((model.runtime ?? 'native') !== requireRun(d.ctx.db, run.runId).runtime)
      return { kind: 'failed', error: new KodaError('runtime.ack_stale'), resetAt: null };
    if (!routing.permitted(run.runId, run.agentId, model)) {
      d.ctx.db.write((tx) => fallbackBlocked(d.ctx, tx, run, run.modelId, 'crossing'));
      return { kind: 'failed', error: new KodaError('model.unavailable'), resetAt: null };
    }
    const skip = cooling(d, routing, run, model);
    if (skip) return skip;
    const outcome = await next(run, messageId, { ...control, model });
    if (outcome.kind !== 'failed' || !TRIGGERS.has(outcome.error.code) || control.signal.aborted)
      return outcome;
    return afterFailure(d, routing, run, model, outcome, unavailable);
  };
}
