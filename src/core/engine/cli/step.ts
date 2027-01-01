import { o200kCount } from '../../context';
import { isKodaError, KodaError } from '../../kernel';
import type { RunFacts, StepControl, StepOutcome } from '../runner/model-step';
import type { RoutedModel, RunnerPorts } from '../runner/ports';
import { PASS_INTERVAL_MS } from '../scheduler/scheduler';
import { hasOrWillHaveUnknownStep, requireRun } from '../runs/rows';
import { assertCurrent, checked, request, sameTarget } from './authority';
import type { CliHost, Instance, Attempt } from './host';
import { bridgeNotice } from './notice';
import { interrupt } from './host';
import type { CliTarget, CliRequest } from './ports';
import type { Processes } from './process';
import { prompt } from './prompt';
import { needsHandoff, retire, saved } from './state';
import { stream, subscriptionBudget } from './stream';
import { cliFailure } from './usage';

const SIGNED_OUT = 'provider.cli_signed_out';
const codeOf = (error: unknown) => (isKodaError(error) ? error.code : undefined);

function crashed(
  host: CliHost,
  s: Instance,
  runId: string,
  lose: (instance: Instance) => void,
): StepOutcome {
  const { ctx, transitions } = host;
  const row = requireRun(ctx.db, runId);
  const resumable = !!(s.caps.resume && s.handle?.externalId) && row.recovery_count === 0;
  const autoResume = resumable && !hasOrWillHaveUnknownStep(ctx.db, runId);
  if (!resumable) lose(s);
  transitions.apply(runId, 'cli_exit', 'system', { resumable, autoResume });
  if (autoResume) ctx.cli?.retryAfterDrain(runId);
  return { kind: 'gated' };
}
/**
 * The host of the CLI is away, and its supervisor there ends the process (L05 §4.3). The run waits
 * for the host and goes on in the same thread. A call whose outcome nobody knows needs a person.
 */
function linkLost(
  host: CliHost,
  s: Instance | undefined,
  runId: string,
  lose: (instance: Instance) => void,
): StepOutcome {
  if (s?.handle && hasOrWillHaveUnknownStep(host.ctx.db, runId))
    return crashed(host, s, runId, lose);
  if (s?.handle && !(s.caps.resume && s.handle.externalId)) lose(s);
  return held(host, runId, 'offline');
}
function held(
  host: CliHost,
  runId: string,
  reason: 'task-limit' | 'runtime-unavailable' | 'offline',
  error?: KodaError,
): StepOutcome {
  const params = error?.messageRef.params;
  host.transitions.apply(runId, 'condition', 'system', {
    holdReason: reason,
    ...(error ? { errorCode: error.code } : {}),
    ...(params ? { errorParams: params } : {}),
  });
  return { kind: 'gated' };
}
// The registry can withdraw a runtime during a turn. Retire it at the boundary.
function canContinue({ ctx, deps }: CliHost, runId: string, model: RoutedModel, target: CliTarget) {
  try {
    const input = request(ctx, deps, requireRun(ctx.db, runId), model);
    return sameTarget(checked(deps, input), target);
  } catch {
    return false;
  }
}
function boundRun(
  { deps }: CliHost,
  runId: string,
  model: RoutedModel,
  input: CliRequest,
  target: CliTarget,
) {
  const facts = deps.context.runs.run(runId);
  if (
    (target.hostId === null && target.credentialId !== model.credentialId) ||
    model.connectionId !== input.connectionId ||
    !facts
  )
    throw new KodaError('runtime.ack_stale');
  return facts;
}
export function createStep(host: CliHost, pool: Processes) {
  const { ctx, deps } = host;
  return async function step(
    run: RunFacts,
    messageId: string,
    control: StepControl,
    model: RoutedModel,
    ports: RunnerPorts,
  ): Promise<StepOutcome> {
    const runId = run.runId;
    const row = requireRun(ctx.db, runId);
    const a: Attempt = { runId, messageId, stop: new AbortController(), started: false };
    let s: Instance | undefined;
    let approved: CliTarget | undefined;
    let dispose = false;
    let signedOut = false;
    let afterFinish: (() => void) | undefined;
    function lose(instance: Instance) {
      dispose = true;
      afterFinish = retire(ctx, instance);
    }
    function failure(cause: unknown): StepOutcome {
      const error = isKodaError(cause) ? cause : new KodaError('runtime.protocol_error');
      if (
        error.code === 'limit.reached' &&
        error.messageRef.params?.['limit'] === 'runtimes.maxProcesses'
      ) {
        // A one-shot process may free a slot without delivering a session lifecycle callback.
        pool.capped.set(row.id, ctx.clock.now() + PASS_INTERVAL_MS);
        return held(host, runId, 'task-limit');
      }
      if (error.code === 'host.offline') return linkLost(host, s, runId, lose);
      if (s?.start.resumeExternalId || (s?.handle && s.pid === null)) {
        lose(s);
        return cliFailure(error, ctx.clock.now());
      }
      if (error.code === 'runtime.process_exited' && s?.handle)
        return crashed(host, s, runId, lose);
      if (
        [
          'runtime.ack_stale',
          'runtime.blocked_by_policy',
          'runtime.bridge_forward_refused',
          'runtime.host_login_missing',
          'runtime.not_installed',
          'runtime.not_executable',
          'runtime.version_unsupported',
        ].includes(error.code)
      ) {
        // A change after the boundary can strand the history. The next dispatch transfers it (R4061).
        const prior = saved(ctx, run);
        if (approved && !(prior && needsHandoff(prior))) pool.denied.set(runId, approved);
        return held(host, runId, 'runtime-unavailable', error);
      }
      return cliFailure(error, ctx.clock.now());
    }
    const onAbort = () => {
      const reason = control.signal.reason;
      if (s)
        interrupt(s, reason === 'kill' ? 'kill-switch' : reason === 'quit' ? 'shutdown' : 'user');
      a.stop.abort(reason);
    };
    if (control.signal.aborted) return { kind: 'cut' };
    control.signal.addEventListener('abort', onAbort, { once: true });
    try {
      const input = request(ctx, deps, row, model);
      const target = checked(deps, input);
      approved = target;
      const facts = boundRun(host, runId, model, input, target);
      const needsSkill = ctx.db.conn
        .prepare(
          "select 1 from session_events where run_id=? and type='run.queued' and json_extract(payload,'$.directive.kind')='skill'",
        )
        .get(runId);
      const validate = () => {
        if (a.stop.signal.aborted || s?.close || (s && !s.lease?.valid()))
          throw new KodaError('runtime.killed');
        if (!ports.routing?.permitted(runId, run.agentId, model))
          throw new KodaError('runtime.blocked_by_policy');
        const current = assertCurrent(ctx, deps, runId, input, target);
        if (needsSkill && !current.skillsSynced) throw new KodaError('skill.not_available');
      };
      validate();
      const exhausted = subscriptionBudget(ports, run);
      if (exhausted) return exhausted;
      const prepared = await prompt(host, facts, a.stop.signal);
      validate();
      s = await pool.acquire(
        {
          input,
          target,
          model: { slug: facts.modelSlug, effort: model.effort },
          instructions: prepared.instructions,
        },
        a,
      );
      const lease = s.lease!;
      await lease.beforeTurn(runId, a.stop.signal);
      validate();
      const message = prepared.message(lease);
      const systemTokens = o200kCount(prepared.instructions);
      validate();
      const handle = await pool.open(s);
      bridgeNotice(ctx, run, target);
      validate();
      const blocked = subscriptionBudget(ports, run);
      if (blocked) {
        dispose = true;
        return blocked;
      }
      const turn = { message, runId, turnId: ctx.ids.next('stp'), signal: a.stop.signal };
      a.turn = turn;
      const result = await stream({
        host,
        s,
        a,
        run,
        input: facts,
        turn,
        handle,
        ports,
        systemTokens,
        started: prepared.started,
      });
      if (a.interrupt === 'budget') {
        dispose = true;
        // Tail reports can cross a period limit while an interrupted turn drains.
        return subscriptionBudget(ports, run) ?? { kind: 'cut' };
      }
      if (result.kind === 'failed' && result.error.code === 'runtime.process_exited')
        return crashed(host, s, runId, lose);
      if (result.kind === 'failed' && result.error.code === 'host.offline') {
        dispose = true;
        return linkLost(host, s, runId, lose);
      }
      signedOut = result.kind === 'failed' && codeOf(result.error) === SIGNED_OUT;
      dispose = result.kind === 'failed' || !canContinue(host, runId, model, target);
      return result;
    } catch (cause) {
      dispose = true;
      if (control.signal.aborted || a.stop.signal.aborted) return { kind: 'cut' };
      signedOut = codeOf(cause) === SIGNED_OUT;
      return failure(cause);
    } finally {
      control.signal.removeEventListener('abort', onAbort);
      if (s) {
        try {
          if (dispose || !s.handle) await pool.dispose(s);
        } finally {
          // Nobody may use a turn whose login is gone, not even to end it. The person needs the
          // first reason, so that alone is not another failure.
          await pool
            .finish(s)
            .catch((error: unknown) => {
              if (!signedOut || codeOf(error) !== 'guardrail.scope_race') throw error;
            })
            .finally(afterFinish);
        }
      }
    }
  };
}
