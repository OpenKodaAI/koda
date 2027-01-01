import {
  SECURE_FORM_TTL_MS,
  SecretRefSchema,
  type SecureFormField,
} from '@koda/contracts/entities/vault';
import type { Id } from '@koda/contracts/ids';
import * as z from 'zod';
import { writePersistently, type ChangeFeed, type Db, type WriteTx } from '../db';
import { KodaError, type CancelTimer, type Clock, type IdGenerator, type Logger } from '../kernel';
import { vaultTopic, type Emitter } from './emit';
import type { OneUseForms } from './one-use-forms';
import type { AgentFormOutcome, AgentFormRequest, AgentForms } from './ports';

/**
 * Agent-origin Secure Forms (L03 §5.4 "Agent forms", steps 1–4). Only `core/secrets` writes the
 * `secure_forms` and `secrets` tables:
 *
 * - `open` inserts the pending form (bound to one target origin and the requesting agent) in the
 *   caller's transaction, so the run's `input.requested` line and the form commit together.
 * - `secrets.submitRequested` answers it and, in the same transaction, binds the stored value to
 *   `agent:<id>` with `requested_by_agent` and `allowed_origins = target_origins` and marks the
 *   form claimed (`secure-forms.ts`, step 4): there is no moment where the ref is unowned.
 * - `wait` only reads: it resolves once the form is submitted, expired or cancelled.
 */

/** `secure_forms.purpose_key` of agent forms; the form block carries the agent's own words. */
export const AGENT_FORM_PURPOSE = 'secure_form.purpose.agent_request';

/** The one field of an agent form (L08 §5.10: one `secret` field). */
export const AGENT_FORM_FIELD = 'value';

interface Row {
  id: string;
  agent_id: string | null;
  state: 'pending' | 'submitted' | 'cancelled' | 'expired';
  result_refs: string | null;
  claimed_by: string | null;
  expires_at: number;
}

const Refs = z.record(z.string(), SecretRefSchema);

export interface AgentFormsDeps {
  db: Db;
  feed: ChangeFeed;
  clock: Clock;
  ids: IdGenerator;
  emit: Emitter;
  once: OneUseForms;
  /** Subscribes to form changes the store commits (submit, cancel, expiry, sweep). */
  onFormChanged(listener: (formId: string) => void): () => void;
  changed(tx: WriteTx, formId: string): void;
  logger?: Pick<Logger, 'warn'>;
}

export function createAgentForms(deps: AgentFormsDeps): AgentForms {
  const { db, clock } = deps;
  const byId = db.conn.prepare("select * from secure_forms where id = ? and origin = 'agent'");
  const get = (id: string) => byId.get(id) as Row | undefined;

  function close(tx: WriteTx, id: Id<'sfm'>, to: 'expired' | 'cancelled'): void {
    const changed = tx.conn
      .prepare(
        `update secure_forms set state = ?, answered_at = ? where id = ? and origin = 'agent' and state = 'pending'`,
      )
      .run(to, clock.now(), id).changes;
    if (changed === 0) return;
    if (to === 'cancelled') {
      deps.emit.emit(
        tx,
        'secure_form.cancelled',
        'system',
        { formId: id, origin: 'agent', purposeKey: AGENT_FORM_PURPOSE },
        { kind: 'secure_form', id },
      );
    }
    deps.feed.append(tx, [vaultTopic()]);
    deps.changed(tx, id);
  }

  /** The outcome of a form that is no longer pending (read-only). */
  function outcomeOf(id: string): AgentFormOutcome | undefined {
    const row = get(id);
    if (!row) return { state: 'cancelled' };
    if (row.state === 'pending') return undefined;
    if (row.state !== 'submitted') return { state: row.state };
    // Bound at submit (step 4): the claim names the requesting agent, or the ref is not the run's.
    if (row.agent_id === null || row.claimed_by !== `agent:${row.agent_id}`) {
      return { state: 'cancelled' };
    }
    const refs = Refs.safeParse(JSON.parse(row.result_refs ?? '{}'));
    const ref = refs.success ? refs.data[AGENT_FORM_FIELD] : undefined;
    return ref === undefined ? { state: 'expired' } : { state: 'submitted', ref };
  }

  const forms: AgentForms = {
    openOnce(tx, request, check) {
      const { id, field } = forms.open(tx, request);
      const expiresAt = get(id)?.expires_at;
      if (expiresAt === undefined) throw new KodaError('secure_form.not_found');
      // The marker survives a restart so a lost invocation can never become a vault write.
      tx.conn
        .prepare('update secure_forms set claimed_by = ? where id = ?')
        .run(deps.once.marker, id);
      const take = deps.once.issue(tx, id, request, field, expiresAt, check);
      let waited = false;
      return {
        id,
        field,
        expiresAt,
        async wait(signal) {
          if (waited) throw new KodaError('secure_form.answered');
          waited = true;
          const outcome = await forms.wait(id, signal);
          const value = take();
          if (value !== undefined && !signal.aborted) return { state: 'submitted', value };
          return { state: outcome.state === 'expired' ? 'expired' : 'cancelled' };
        },
      };
    },
    open(tx: WriteTx, request: AgentFormRequest) {
      const id = deps.ids.next('sfm');
      const now = clock.now();
      const field: SecureFormField = {
        name: AGENT_FORM_FIELD,
        label: request.name,
        kind: 'secret',
        required: true,
        secretKind: 'generic',
      };
      tx.conn
        .prepare(
          `insert into secure_forms (id, origin, agent_id, conversation_id, run_id, target_origins,
             purpose_key, fields, expires_at, created_at)
           values (?, 'agent', ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          request.agentId,
          request.conversationId,
          request.runId,
          JSON.stringify([request.origin]),
          AGENT_FORM_PURPOSE,
          JSON.stringify([field]),
          now + SECURE_FORM_TTL_MS,
          now,
        );
      deps.emit.emit(
        tx,
        'secure_form.requested',
        `agent:${request.agentId}`,
        { formId: id, origin: 'agent', purposeKey: AGENT_FORM_PURPOSE },
        { kind: 'secure_form', id },
      );
      deps.feed.append(tx, [vaultTopic()]);
      return { id, field };
    },

    cancelForRun(runId, tx) {
      const pending = tx.conn
        .prepare(
          "select id from secure_forms where origin = 'agent' and run_id = ? and state = 'pending'",
        )
        .pluck()
        .all(runId) as Id<'sfm'>[];
      for (const id of pending) close(tx, id, 'cancelled');
      return pending.length;
    },

    wait(id: Id<'sfm'>, signal: AbortSignal): Promise<AgentFormOutcome> {
      return new Promise((resolve, reject) => {
        let done = false;
        let cancelTimer: CancelTimer = () => undefined;
        let unsubscribe: () => void = () => undefined;
        const finish = (outcome: AgentFormOutcome) => {
          if (done) return;
          done = true;
          cancelTimer();
          unsubscribe();
          signal.removeEventListener('abort', onAbort);
          resolve(outcome);
        };
        const check = () => {
          if (done) return;
          try {
            const outcome = outcomeOf(id);
            if (outcome) finish(outcome);
          } catch (error) {
            done = true;
            cancelTimer();
            unsubscribe();
            reject(error instanceof KodaError ? error : new KodaError('core.internal'));
          }
        };
        const end = (to: 'expired' | 'cancelled') => {
          cancelTimer();
          cancelTimer = writePersistently(deps, 'the end of a form', () => {
            db.write((tx) => close(tx, id, to));
            check();
          });
        };
        const onAbort = () => {
          if (!done) end('cancelled');
        };
        const row = get(id);
        if (!row) {
          reject(new KodaError('secure_form.not_found'));
          return;
        }
        unsubscribe = deps.onFormChanged((formId) => {
          if (formId === id) check();
        });
        cancelTimer = clock.setTimer(Math.max(0, row.expires_at - clock.now()), () => {
          end('expired');
        });
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
        check();
      });
    },
  };
  return forms;
}
