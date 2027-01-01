import { parseEventPayload } from '@koda/contracts/events';
import type { EventStore, JsonValue } from '../../db';
import { KodaError } from '../../kernel';
import { createLoopLimits, type LimitVerdict, type LoopLimits } from './loop';
import { createLimitSettings, type LimitSettings, type LimitSettingsDeps } from './settings';

/**
 * Package A's limits (L09 §2.5, §5.12): the `setLimits` settings and the per-run loop limits.
 * Every verdict other than `ok` records one `limit.reached` event (§3.4), written once the
 * caller's transaction (if any) has ended.
 */
export interface LimitsService extends LimitSettings {
  loop: LoopLimits;
}

export interface LimitsDeps extends LimitSettingsDeps {
  events: EventStore;
  /** The run's agent, for the event payload. */
  agentOf(runId: string): string | undefined;
}

export function createLimits(deps: LimitsDeps): LimitsService {
  const settings = createLimitSettings(deps);
  const inner = createLoopLimits(deps.clock, settings.get);
  const reached = (runId: string, verdict: LimitVerdict): LimitVerdict => {
    if (verdict.kind === 'ok') return verdict;
    const limit = verdict.kind === 'approval' ? verdict.limit : verdict.kind;
    const agentId = deps.agentOf(runId);
    const parsed = parseEventPayload('limit.reached', {
      limit,
      runId,
      ...(agentId === undefined ? {} : { agentId }),
    });
    if (!parsed.success) throw new KodaError('core.internal', { detail: 'invalid limit.reached' });
    deps.db.whenIdle(() =>
      deps.db.write((tx) => {
        deps.events.append(tx, {
          name: 'limit.reached',
          principal: 'system',
          payload: parsed.data as Record<string, JsonValue>,
          entityKind: 'run',
          entityId: runId,
        });
      }),
    );
    return verdict;
  };
  const loop: LoopLimits = {
    ...inner,
    step: (runId) => reached(runId, inner.step(runId)),
    beforeToolCall: (runId, call) => reached(runId, inner.beforeToolCall(runId, call)),
    afterToolCall: (runId, ok) => reached(runId, inner.afterToolCall(runId, ok)),
  };
  return { ...settings, loop };
}
