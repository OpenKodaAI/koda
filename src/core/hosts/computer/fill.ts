import * as z from 'zod';
import { LINK_LIMITS } from '@koda/contracts/link/shared';
import type { Db, WriteTx } from '../../db';
import { asKodaError, KodaError, type Logger } from '../../kernel';
import type { HomeCalls, HomeRun, IsOver } from '../home';
import type { CoreLinks } from '../link/ports';

/**
 * `home.vault.requestFill` (L24b §5.20, L23 §5.11, L03 §5.3): the browser of a host asks for one
 * value of a sign-in. This desktop checks the entry and the site, asks its person each time, sends
 * the value once and answers after the host has it. The question outlives the link and this Core. A
 * value goes only over the link that is there when the person says yes, and never a second time.
 */

const FieldSchema = z.enum(['username', 'password', 'totp']);
export type FillField = z.infer<typeof FieldSchema>;
export interface FillCall {
  callId: string;
  secretRef: string;
  /** Of the page, as the host says. It decides nothing. */
  origin: string;
  /** Of the frame that holds the field, as the host says. It is held against the entry. */
  frameOrigin: string;
  fields: readonly FillField[];
}
export type FillReply = { status: 'filled_sent' } | { status: 'denied'; code: string };
export type FillRun = Omit<HomeRun, 'grants'>;

/** The vault and the rules of this computer. Each of them throws when the answer is no. */
export interface FillOwner {
  /** Whether the entry may leave for a host at all, and whether it belongs to this site. */
  check(run: FillRun, call: FillCall): void;
  /** The question, with what was checked here. */
  raise(tx: WriteTx, run: FillRun, call: FillCall): string;
  /** The rules as they are after the answer. A yes does not lift the kill switch. */
  still(tx: WriteTx, run: FillRun, call: FillCall): void;
  /** What the field gets, right before it is sent. A one-time code, never its seed. */
  value(run: FillRun, call: FillCall, field: FillField): Promise<string>;
}

const TOOL = 'browser_fill_secret';
/** The answer when nothing can reach the field: the switch is off, or the link is gone. */
const NOT_ON_HOST = 'computer.secret_not_on_host';

const Parked = z.object({
  agentId: z.string(),
  sessionId: z.string(),
  secretRef: z.string(),
  origin: z.string(),
  frameOrigin: z.string(),
  fields: z.array(FieldSchema),
  approvalId: z.string(),
  /** It may be on its way from here on, so it is never sent again. */
  started: z.literal(true).optional(),
});
type Parked = z.infer<typeof Parked>;
interface Job {
  run: FillRun;
  call: FillCall;
}
type State = 'pending' | 'allowed' | 'ended';

export function createFills(deps: {
  db: Db;
  logger: Logger;
  calls: Pick<HomeCalls, 'find' | 'save' | 'pending' | 'isServed'>;
  cores: Pick<CoreLinks, 'current'>;
  owner: FillOwner;
}) {
  const { db, logger, calls, cores, owner } = deps;
  const waiting = new Map<string, Set<(reply: FillReply) => void>>();
  const busy = new Set<string>();
  const keyOf = ({ run, call }: Job) => `${run.hostId} ${call.callId}`;

  function save(
    tx: WriteTx,
    { run, call }: Job,
    to: { answer: FillReply } | { payload: Parked },
  ): void {
    const { hostId, rootRunId, runId } = run;
    const answer = 'answer' in to ? to.answer : null;
    const sent = answer?.status === 'filled_sent' ? 'applied' : 'denied';
    calls.save(tx, {
      ...{ hostId, rootRunId, runId, callId: call.callId, tool: TOOL, seq: null, answer },
      outcome: answer ? sent : 'pending_approval',
      payload: 'payload' in to ? to.payload : null,
    });
  }
  function end(job: Job, answer: FillReply): void {
    db.write((tx) => save(tx, job, { answer }));
    tell(job, answer);
  }
  function tell(job: Job, answer: FillReply): void {
    const key = keyOf(job);
    for (const done of waiting.get(key) ?? []) done(answer);
    waiting.delete(key);
  }
  const refuse = (job: Job, error: unknown) =>
    end(job, { status: 'denied', code: asKodaError(error).code });
  /** The run may have been stopped since it asked. Then no value leaves for it any more. */
  function requireServed({ run }: Job): void {
    if (!calls.isServed(run)) throw new KodaError('guardrail.denied');
  }

  function begin(job: Job): Promise<void> {
    const { run, call } = job;
    owner.check(run, call);
    const { agentId, sessionId } = run;
    const { secretRef, origin, frameOrigin, fields } = call;
    db.write((tx) => {
      requireServed(job);
      const approvalId = owner.raise(tx, run, call);
      const payload = { agentId, sessionId, secretRef, origin, frameOrigin, approvalId };
      save(tx, job, { payload: { ...payload, fields: [...fields] } });
    });
    return Promise.resolve();
  }

  /** The person said yes, perhaps while the link was away or before this Core began. */
  async function send(job: Job, parked: Parked): Promise<void> {
    const { run, call } = job;
    const session = cores.current(run.hostId);
    if (!session) throw new KodaError(NOT_ON_HOST);
    owner.check(run, call);
    const values: string[] = [];
    for (const field of call.fields) values.push(await owner.value(run, call, field));
    db.writeDurable((tx) => {
      requireServed(job);
      owner.still(tx, run, call);
      save(tx, job, { payload: { ...parked, started: true } });
    });
    try {
      await session.call.hostlink.runs.credentials({
        runId: run.runId as `run_${string}`,
        credentials: values.map((value) => ({
          ...{ ref: call.secretRef as `secret://${string}`, kind: 'vault-fill' as const, value },
          ...{ ttlMs: LINK_LIMITS.fillTtlMs, fillCallId: call.callId },
        })),
      });
    } catch (error) {
      // The host may have it. Without its word it is told no, and it fills only after a yes.
      logger.info('a value was not taken by its host', { hostId: run.hostId, error });
      throw new KodaError(NOT_ON_HOST);
    }
    end(job, { status: 'filled_sent' });
  }

  function work(job: Job, what: () => Promise<void>): void {
    const key = keyOf(job);
    if (busy.has(key)) return;
    busy.add(key);
    void Promise.resolve()
      .then(what)
      .catch((error: unknown) => refuse(job, error))
      .catch((error: unknown) => logger.error('fill of a host', { error }))
      .finally(() => busy.delete(key));
  }

  function* open(): Generator<{ job: Job; parked: Parked }> {
    for (const row of calls.pending()) {
      if (row.tool !== TOOL) continue;
      const parked = Parked.parse(row.payload);
      const { hostId, runId, rootRunId, callId } = row;
      const { agentId, sessionId, secretRef, origin, frameOrigin, fields } = parked;
      const run = { hostId, runId, rootRunId, agentId, sessionId };
      yield { job: { run, call: { callId, secretRef, origin, frameOrigin, fields } }, parked };
    }
  }

  return {
    /** A repeat waits beside the first, or gets the stored answer. Nothing is sent for it. */
    call(run: HomeRun, call: FillCall, signal: AbortSignal | undefined): Promise<FillReply> {
      const { grants: _grants, ...asker } = run;
      const job: Job = { run: asker, call };
      const row = calls.find(run.hostId, call.callId);
      if (row && (row.tool !== TOOL || row.runId !== run.runId))
        return Promise.reject(new KodaError('rpc.forbidden'));
      if (row && row.outcome !== 'pending_approval')
        return Promise.resolve(row.answer as FillReply);
      const key = keyOf(job);
      const answer = new Promise<FillReply>((resolve, reject) => {
        const there = waiting.get(key) ?? new Set();
        waiting.set(key, there.add(resolve));
        const gone = () => {
          there.delete(resolve);
          reject(new KodaError('rpc.cancelled'));
        };
        signal?.addEventListener('abort', gone, { once: true });
      });
      if (!row) work(job, () => begin(job));
      return answer;
    },
    /** Approvals may have been answered, or have run out. */
    look(stateOf: (approvalId: string) => State): void {
      for (const { job, parked } of open()) {
        if (parked.started || busy.has(keyOf(job))) continue;
        const state = stateOf(parked.approvalId);
        if (state === 'allowed') work(job, () => send(job, parked));
        if (state === 'ended') refuse(job, new KodaError('guardrail.denied'));
      }
    },
    /** A run is over, and so are its questions that nobody answered (see `createMcpCalls`). */
    over(tx: WriteTx, ended: IsOver, cancel: (approvalId: string) => void): void {
      for (const { job, parked } of open()) {
        if (parked.started || !ended(job.run)) continue;
        cancel(parked.approvalId);
        const answer: FillReply = { status: 'denied', code: 'guardrail.denied' };
        save(tx, job, { answer });
        tx.afterCommit(() => tell(job, answer));
      }
    },
    /** What the Core before this one had begun to send. Nobody heard that it arrived. */
    recover(): void {
      for (const { job, parked } of open())
        if (parked.started) end(job, { status: 'denied', code: NOT_ON_HOST });
    },
  };
}
export type Fills = ReturnType<typeof createFills>;
