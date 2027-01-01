import type { Principal } from '@koda/contracts/principal';
import { writePersistently, type ChangeFeed, type Db, type WriteTx } from '../../db';
import {
  KodaError,
  type CancelTimer,
  type Clock,
  type IdGenerator,
  type Logger,
} from '../../kernel';
import type { InputExpiry, RunFacts, SessionEventSink } from './deps';
import {
  answeredOutcome,
  checkAnswer,
  type AnswerInput,
  type InputKind,
  type InputOutcome,
} from './answer-check';

/**
 * Pending `ask_user` / `request_decision` requests (L08 §2.5, §4.3, §5.9). A request is a row in
 * `agent_inputs`; the tool call waits on it. The first answer wins (`UPDATE … WHERE state =
 * 'pending'`); expiry follows L09 §5.8.1 (attended / unattended) on the injected clock; a new user
 * message or a stopped run cancels it (`superseded`). Every outcome returns a result to the model,
 * because an unanswered question grants nothing (§4.3).
 */

export const MAX_PENDING_INPUTS = 4;

interface Row {
  id: string;
  step_id: string;
  run_id: string;
  state: 'pending' | 'answered' | 'expired' | 'cancelled';
  expires_at: number | null;
  answer: string | null;
  answered_by: string | null;
}

export interface AgentInputsDeps {
  db: Db;
  feed: ChangeFeed;
  clock: Clock;
  ids: IdGenerator;
  events: SessionEventSink;
  runs: RunFacts;
  expiry: InputExpiry;
  logger?: Pick<Logger, 'warn'>;
}

export interface OpenRequest {
  kind: InputKind;
  runId: string;
  stepId: string;
  sessionId: string;
  unattended: boolean;
}

const kindOf = (id: string): InputKind => (id.startsWith('frm_') ? 'ask_user' : 'request_decision');

export function createAgentInputs(deps: AgentInputsDeps) {
  const { db, clock } = deps;
  const waiters = new Map<string, { resolve: (o: InputOutcome) => void; cancel: CancelTimer }>();
  const byId = db.conn.prepare('select * from agent_inputs where id = ?');
  const get = (id: string) => byId.get(id) as Row | undefined;

  function settle(id: string, outcome: InputOutcome): void {
    const waiter = waiters.get(id);
    if (!waiter) return;
    waiters.delete(id);
    waiter.cancel();
    waiter.resolve(outcome);
  }

  function outcomeOf(row: Row): InputOutcome | undefined {
    if (row.state === 'pending') return undefined;
    if (row.state === 'answered' && row.answer !== null) return answeredOutcome(row.answer);
    // A stored `cancelled` row does not say whether a new message superseded it or the run was
    // stopped: it reads `cancelled`, never a cause it cannot know (adv-m3 tools #25).
    return { answered: false, reason: row.state === 'expired' ? 'expired' : 'cancelled' };
  }

  function sessionOf(runId: string): string {
    const facts = deps.runs.facts(runId);
    if (!facts) throw new KodaError('run.not_found');
    return facts.sessionId;
  }

  /** Creates the request inside the tool call's transaction; returns its id. */
  function open(tx: WriteTx, request: OpenRequest): { id: string; expiresAt: number } {
    const pending = tx.conn
      .prepare("select count(*) from agent_inputs where run_id = ? and state = 'pending'")
      .pluck()
      .get(request.runId) as number;
    if (pending >= MAX_PENDING_INPUTS) throw new KodaError('tool.too_many_pending_inputs');
    const id = deps.ids.next(request.kind === 'ask_user' ? 'frm' : 'dec');
    const expiresAt = clock.now() + deps.expiry.expiryMs(request.unattended);
    tx.conn
      .prepare('insert into agent_inputs (id, step_id, run_id, expires_at) values (?, ?, ?, ?)')
      .run(id, request.stepId, request.runId, expiresAt);
    deps.events.append(tx, {
      sessionId: request.sessionId,
      runId: request.runId,
      stepId: request.stepId,
      type: 'input.requested',
      payload: { requestId: id, kind: request.kind },
      principal: 'system',
    });
    return { id, expiresAt };
  }

  /** Ends a pending request without an answer (expiry, supersede, abort) and wakes its call. */
  function close(
    id: string,
    to: 'expired' | 'cancelled',
    reason: 'expired' | 'superseded' | 'cancelled',
    tx?: WriteTx,
  ): boolean {
    const run = (w: WriteTx) => {
      const row = get(id);
      if (!row) return false;
      const changed = w.conn
        .prepare("update agent_inputs set state = ? where id = ? and state = 'pending'")
        .run(to, id).changes;
      if (changed === 0) return false;
      if (to === 'expired') {
        deps.events.append(w, {
          sessionId: sessionOf(row.run_id),
          runId: row.run_id,
          stepId: row.step_id,
          type: 'input.expired',
          payload: { requestId: id, kind: kindOf(id) },
          principal: 'system',
        });
      }
      w.afterCommit(() => settle(id, { answered: false, reason }));
      return true;
    };
    return tx ? run(tx) : db.write(run);
  }

  /** Resolves when the request is answered, expires or is cancelled; `signal` cancels it. */
  function wait(id: string, signal: AbortSignal): Promise<InputOutcome> {
    const row = get(id);
    if (!row) return Promise.reject(new KodaError('tool.input_not_pending'));
    const done = outcomeOf(row);
    if (done) return Promise.resolve(done);
    return new Promise((resolve) => {
      const left = Math.max(0, (row.expires_at ?? Infinity) - clock.now());
      const waiter = { resolve, cancel: (): void => undefined };
      waiters.set(id, waiter);
      // Nobody waits for a timer or for the end of a signal, so a write that fails is repeated.
      const end = (to: 'expired' | 'cancelled') => {
        if (waiters.get(id) !== waiter) return;
        waiter.cancel();
        waiter.cancel = writePersistently(
          deps,
          'the end of a question',
          () => void close(id, to, to),
        );
      };
      if (Number.isFinite(left)) waiter.cancel = clock.setTimer(left, () => end('expired'));
      const onAbort = () => end('cancelled');
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  function checked(row: Row, input: AnswerInput) {
    const args = db.conn
      .prepare('select args_json from tool_calls where step_id = ?')
      .pluck()
      .get(row.step_id) as string | undefined;
    return checkAnswer(kindOf(row.id), args, input);
  }

  /** `toolInputs.answer` (L08 §3.2): first answer wins; a later one gets `already_answered`. */
  function answer(input: AnswerInput, principal: Principal) {
    const row = get(input.requestId);
    if (!row) throw new KodaError('tool.input_not_pending');
    if (row.state === 'answered') throw new KodaError('tool.input_already_answered');
    if (row.state !== 'pending') throw new KodaError('tool.input_not_pending');
    if (row.expires_at !== null && clock.now() >= row.expires_at) {
      close(row.id, 'expired', 'expired');
      throw new KodaError('tool.input_not_pending');
    }
    const stored = checked(row, input);
    const facts = deps.runs.facts(row.run_id);
    if (!facts) throw new KodaError('run.not_found');
    const changeSeq = db.write((tx) => {
      const won = tx.conn
        .prepare(
          `update agent_inputs set state = 'answered', answer = ?, answered_by = ?, answered_at = ?
            where id = ? and state = 'pending'`,
        )
        .run(JSON.stringify(stored), principal, clock.now(), row.id).changes;
      if (won === 0) {
        const now = get(row.id);
        throw new KodaError(
          now?.state === 'answered' ? 'tool.input_already_answered' : 'tool.input_not_pending',
        );
      }
      deps.events.append(tx, {
        sessionId: facts.sessionId,
        runId: row.run_id,
        stepId: row.step_id,
        type: 'input.answered',
        payload: { requestId: row.id, kind: kindOf(row.id) },
        principal,
      });
      const outcome: InputOutcome = { answered: true, ...stored };
      tx.afterCommit(() => settle(row.id, outcome));
      return deps.feed.append(tx, [
        { topic: 'conversations', entityId: facts.conversationId, op: 'upsert' },
      ]);
    });
    return { value: { ok: true as const }, changeSeq };
  }

  /** Whether exactly this answer of this person is the one that counted. */
  function isAnswer(input: AnswerInput, principal: Principal): boolean {
    const row = get(input.requestId);
    if (row?.state !== 'answered' || row.answered_by !== principal) return false;
    return row.answer === JSON.stringify(checked(row, input));
  }

  /** Frozen port (L06 steer row 16): a new user message cancels the run's pending inputs. */
  function cancelForRun(runId: string, tx: WriteTx): number {
    const ids = tx.conn
      .prepare("select id from agent_inputs where run_id = ? and state = 'pending'")
      .pluck()
      .all(runId) as string[];
    return ids.filter((id) => close(id, 'cancelled', 'superseded', tx)).length;
  }

  /** Expires every due request (boot and a periodic sweep); returns how many. */
  function expireDue(): number {
    const due = db.conn
      .prepare("select id from agent_inputs where state = 'pending' and expires_at <= ?")
      .pluck()
      .all(clock.now()) as string[];
    return due.filter((id) => close(id, 'expired', 'expired')).length;
  }

  return { open, wait, answer, isAnswer, cancelForRun, expireDue };
}

export type AgentInputsService = ReturnType<typeof createAgentInputs>;
