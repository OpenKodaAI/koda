import type { EventName, EventPayload } from '@koda/contracts/events';
import type { PausedReason } from '@koda/contracts/entities/automations';
import type { SkipReason } from '@koda/contracts/entities/automation-runs';
import type { Principal } from '@koda/contracts/principal';
import { publishEvent, type WriteTx } from '../../db';
import type { AutomationsDeps, UnallowedRuntime } from './ports';
import { patchAutomation, readAutomation, type AutomationRow, type RunRow } from './rows';

/** The dependencies plus the few writes every part of the module shares. */
export interface AutomationsCtx extends AutomationsDeps {
  emit<N extends EventName>(
    tx: WriteTx,
    name: N,
    principal: Principal,
    payload: EventPayload<N>,
  ): void;
  /** Tells clients that the automation or one of its runs changed. */
  touch(tx: WriteTx, automationId: string, op?: 'upsert' | 'delete'): void;
  /** The same for what is only in a run, so a host that has the automation has nothing to learn. */
  touchRuns(tx: WriteTx, automationId: string): void;
  runEvent(
    tx: WriteTx,
    automation: AutomationRow,
    runId: string,
    outcome:
      | { kind: 'started' }
      | { kind: 'finished'; status: 'success' | 'skipped' }
      | { kind: 'failed'; code: EventPayload<'automation.run_failed'>['code'] }
      | ({ kind: 'skipped'; reason: SkipReason } & UnallowedRuntime),
  ): void;
  /** Turns it off for `reason`. The schedule restarts from the moment it is turned on again. */
  pause(
    tx: WriteTx,
    automation: AutomationRow,
    reason: PausedReason,
    principal?: Principal,
    /** Where it stopped. */
    on?: EventPayload<'automation.paused'>['pausedOn'],
  ): void;
  /** After a commit that queued a run: dispatches what may start now. */
  dispatch(automationId: string): void;
  /** After a commit that changed a schedule. */
  reschedule(): void;
}

type Hooks = Pick<AutomationsCtx, 'dispatch' | 'reschedule'>;
export const baseOf = (automation: Pick<AutomationRow, 'id' | 'owner_kind'>) => ({
  automationId: automation.id as EventPayload<'automation.deleted'>['automationId'],
  ownerKind: automation.owner_kind,
});

export function createContext(deps: AutomationsDeps, hooks: Hooks): AutomationsCtx {
  const emit: AutomationsCtx['emit'] = (tx, name, principal, payload) => {
    const id = 'automationId' in payload ? String(payload.automationId) : null;
    publishEvent(
      deps.publisher,
      tx,
      name,
      principal,
      payload,
      id === null ? undefined : { entityKind: 'automation', entityId: id },
    );
  };
  const touch: AutomationsCtx['touch'] = (tx, automationId, op = 'upsert') => {
    // Before a delete it was told already, while the row was there.
    if (op === 'upsert') deps.elsewhere?.changed(tx, automationId, op);
    deps.feed.append(tx, [{ topic: 'automations', entityId: automationId, op }]);
  };

  return {
    ...deps,
    ...hooks,
    emit,
    touch,
    touchRuns: (tx, automationId) =>
      deps.feed.append(tx, [{ topic: 'automations', entityId: automationId, op: 'upsert' }]),
    runEvent(tx, automation, runId, outcome) {
      const payload = {
        ...baseOf(automation),
        automationRunId: runId as EventPayload<'automation.run_started'>['automationRunId'],
      };
      switch (outcome.kind) {
        case 'started':
          return emit(tx, 'automation.run_started', 'system', payload);
        case 'finished':
          return emit(tx, 'automation.run_finished', 'system', {
            ...payload,
            status: outcome.status,
          });
        case 'failed':
          return emit(tx, 'automation.run_failed', 'system', { ...payload, code: outcome.code });
        case 'skipped':
          return emit(tx, 'automation.run_skipped', 'system', {
            ...payload,
            reason: outcome.reason,
            ...(outcome.runtime ? { runtime: outcome.runtime } : {}),
            ...(outcome.target ? { target: outcome.target } : {}),
          });
      }
    },
    pause(tx, automation, reason, principal = 'system', on = 'desktop') {
      const current = readAutomation(tx.conn, automation.id);
      if (!current || (current.enabled === 0 && current.paused_reason === reason)) return;
      patchAutomation(tx.conn, automation.id, {
        enabled: 0,
        paused_reason: reason,
        paused_on: on,
        next_run_at: null,
        updated_at: deps.clock.now(),
      });
      emit(tx, 'automation.paused', principal, {
        ...baseOf(automation),
        reason,
        pausedOn: on,
      });
      touch(tx, automation.id);
      tx.afterCommit(hooks.reschedule);
    },
  };
}

export type OpenRun = RunRow & { status: 'queued' | 'prechecking' | 'running' };
