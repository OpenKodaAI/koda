import type { ToolCallOutcome, ToolCallRequest } from '../ports';
import type { PipelineDeps } from './pipeline';
import { availability } from '../registry/availability';
import { readCall } from './calls';
import { argsColumns, type PreparedCall } from './prepare';
import { KodaError } from '../../kernel';

export function bindOperation(
  deps: PipelineDeps,
  call: ToolCallRequest,
  prepared: PreparedCall,
  refused: (urls: readonly string[]) => boolean,
): PreparedCall {
  const { operation, spec, classes } = prepared;
  if (!operation) return prepared;
  const retry = readCall(deps.db, call.stepId)?.resolution === 'run_again';
  const check = (urls: readonly string[]) => {
    if (deps.killSwitch.isEngaged()) throw new KodaError('guardrail.killed');
    if (!deps.registry.enabled(spec.name) || !spec.available(availability(deps.db, call)))
      throw new KodaError('tool.unavailable');
    const current = deps.registry.effectiveFor(spec.name, operation.declared);
    if (current.join() !== classes.join()) throw new KodaError('code.hash_stale');
    const row = readCall(deps.db, call.stepId);
    if (row?.status !== 'running') throw new KodaError('run.invalid_transition');
    if (refused(urls)) throw new KodaError('guardrail.denied');
  };
  return {
    ...prepared,
    spec: {
      ...spec,
      execute: (input, ctx) =>
        spec.execute(input, {
          ...ctx,
          operation: () => {
            const current = (urls: readonly string[] = []) => {
              ctx.signal.throwIfAborted();
              check(urls);
            };
            current();
            return operation.perform(ctx, current, retry);
          },
        }),
    },
  };
}

// The same delivery can arrive again while the first invocation is still preparing or
// waiting for an answer. Share the outcome only with the very same request.
export function operationDeliveries(deps: PipelineDeps) {
  const pending = new Map<string, { identity: string; result: Promise<ToolCallOutcome> }>();
  return async (
    call: ToolCallRequest,
    start: () => Promise<ToolCallOutcome>,
    admitted?: () => void,
  ) => {
    const { runId, agentId, sessionId, stepId, toolName } = call;
    const identity = JSON.stringify([
      runId,
      agentId,
      sessionId,
      toolName,
      !!call.app,
      call.retry?.from,
      call.retry?.binding,
      call.retry?.stepId,
      argsColumns(deps.redactor, call.args).argsDigest,
    ]);
    const previous = pending.get(stepId);
    if (previous) {
      if (previous.identity !== identity) throw new KodaError('run.invalid_transition');
      try {
        return await previous.result;
      } finally {
        admitted?.();
      }
    }
    const result = start();
    pending.set(stepId, { identity, result });
    try {
      return await result;
    } finally {
      pending.delete(stepId);
    }
  };
}
