import type { Principal } from '@koda/contracts/principal';
import type { WriteTx } from '../../db';
import { publishEvent } from '../../db';
import { asKodaError, isKodaError, KodaError, toIso } from '../../kernel';
import type { HomeCaller, HomeRequest, HowItRuns } from './home-tools';
import type { HomeAnswer, HomeCall, HomeOutcome, HomeTool, HostWorkDeps } from './ports';
import { HomeCallSchema } from './schemas';

/**
 * Writes of a run on a host, decided here (L18 §5.13.5, L24b §5.19): at once while it is linked,
 * and later for what it kept while it was not. A call is applied once, whatever is sent twice: its
 * answer is stored in the transaction of its effect.
 */

/** A call that is older starts nobody by itself (L19 §5.4). */
const DAY = 24 * 3_600_000;

type Done = { outcome: HomeOutcome; answer: HomeAnswer; payload?: true };
/** `code`: it failed, and why. Without one it only needs a yes. */
const needsUser = (code?: string): Done => ({
  outcome: 'needs_user',
  answer: { status: 'needs_user', ...(code === undefined ? {} : { code }) },
  payload: true,
});
/** What cannot join a transaction, because it reads or writes files before. */
const ALONE: ReadonlySet<HomeTool> = new Set([
  'remember',
  'forget_memory',
  'create_skill',
  'revise_skill',
]);

export function createHome(deps: HostWorkDeps) {
  const { db, clock, home, seam } = deps;
  const { calls } = seam;

  /** `decided`: a person answers for it now, which is often when the run is over. */
  function callerOf(call: HomeCall, decided = false): HomeCaller {
    const caller = home.caller(call.runId);
    // Else only what a run kept outlives the run.
    const outlives = decided || call.replay !== undefined;
    if (!caller || caller.rootRunId !== call.rootRunId || (caller.ended && !outlives))
      throw new KodaError('rpc.forbidden');
    return caller;
  }

  const requestOf = (call: HomeCall): HomeRequest => ({
    hostId: call.hostId,
    runId: call.runId,
    callId: call.callId,
    tool: call.tool,
    input: home.parse(call.tool, call.input),
    recorded: call.replay,
  });

  const store = (tx: WriteTx, call: HomeCall, { outcome, answer, payload }: Done): HomeAnswer => {
    const { hostId, callId, rootRunId, runId, tool } = call;
    calls.save(tx, {
      ...{ hostId, callId, rootRunId, runId, tool },
      seq: call.replay?.seq ?? null,
      outcome,
      answer,
      payload: payload ? call : null,
    });
    return answer;
  };

  /** §5.4: who still waits for the answer decides how the worker runs, or whether it starts. */
  function howItRuns(call: HomeCall, { ended, rootRunId }: HomeCaller): HowItRuns | 'ask' {
    const { replay } = call;
    if (!replay) return 'waits';
    if (!ended) return replay.waits ? 'waits' : 'alone';
    const old = clock.now() - replay.recordedAt > DAY;
    return old || home.rootSpent(rootRunId) ? 'ask' : 'alone';
  }

  function delegate(
    tx: WriteTx,
    call: HomeCall,
    request: HomeRequest,
    caller: HomeCaller,
    by: Principal | undefined,
  ): Done {
    const how = by ? { own: by } : howItRuns(call, caller);
    const input = request.input as { agent_id?: string; on?: 'host' | 'desktop' };
    if (how === 'ask') {
      publishEvent(deps, tx, 'worker.deferred_waiting', 'system', {
        hostId: call.hostId as `hst_${string}`,
        callId: call.callId,
        rootRunId: call.rootRunId as `run_${string}`,
        ...(input.agent_id === undefined ? {} : { agentId: input.agent_id as `agt_${string}` }),
        recordedAt: toIso(call.replay?.recordedAt ?? clock.now()),
      });
      return needsUser();
    }
    const worker = home.delegate(tx, request, how);
    const where = place(tx, call, worker.workerRunId, input.on ?? 'host', how !== 'waits');
    return { outcome: 'applied', answer: { status: 'worker', ...worker, where } };
  }

  const place = (
    tx: WriteTx,
    call: HomeCall,
    workerRunId: string,
    wanted: 'host' | 'desktop',
    detached: boolean,
  ) =>
    seam.place(tx, {
      hostId: call.hostId,
      callId: call.callId,
      callerRunId: call.runId,
      rootRunId: call.rootRunId,
      workerRunId,
      wanted,
      detached,
    });

  /** Everything but `ALONE`. `by`: the person who decides it now. */
  function apply(tx: WriteTx, call: HomeCall, by?: Principal): Done {
    const caller = callerOf(call, by !== undefined);
    const request = requestOf(call);
    if (call.replay) home.raise(tx, caller.sessionId, call.replay);
    const { decision } = home.decide(tx, request);
    if (decision === 'deny') throw new KodaError('guardrail.denied');
    if (decision === 'ask' && !by) return needsUser();
    if (call.tool === 'delegate') return delegate(tx, call, request, caller, by);
    if (call.tool.startsWith('channel_')) {
      const { output, worker } = home.channel(tx, request);
      // An assignment goes on when the run of the lead ends (L19 §5.2).
      if (worker) place(tx, call, worker.workerRunId, 'host', true);
      return { outcome: 'applied', answer: { status: 'done', output, untrusted: false } };
    }
    if (call.tool.startsWith('routine_'))
      return { outcome: 'applied', answer: { status: 'done', ...home.routines(tx, request) } };
    const result = home.tasks(tx, request, calls.applied(call.runId, 'task_create'));
    return { outcome: 'applied', answer: { status: 'done', ...result } };
  }

  async function alone(call: HomeCall, decided = false): Promise<Done> {
    const caller = callerOf(call, decided);
    const request = requestOf(call);
    const { decision, reasons } = db.write((tx) => {
      if (call.replay) home.raise(tx, caller.sessionId, call.replay);
      return home.decide(tx, request);
    });
    if (decision === 'deny') throw new KodaError('guardrail.denied');
    const { output, pending } = await home.alone(request, decision === 'ask' ? reasons : []);
    return pending
      ? { outcome: 'pending_approval', answer: { status: 'pending_approval', output } }
      : { outcome: 'applied', answer: { status: 'done', output, untrusted: false } };
  }

  /** A refusal is an answer. A fault is not: nothing is kept, and the host sends it again. */
  function refusal(call: HomeCall, error: unknown): Done {
    if (!isKodaError(error)) throw error;
    const { code, messageRef, retryable } = asKodaError(error);
    if (code === 'core.internal' || code === 'rpc.forbidden' || retryable) throw error;
    // Nobody reads the answer of a call that was kept, so a person gets to see it.
    if (call.replay) return needsUser(code);
    const outcome = code === 'guardrail.denied' ? 'denied' : 'failed';
    const { params } = messageRef;
    return { outcome, answer: { status: 'refused', code, ...(params ? { params } : {}) } };
  }

  return {
    /** `home.*` of L24b §3.4 for the tools of `HOME_TOOLS`. */
    async call(input: unknown): Promise<HomeAnswer> {
      const parsed = HomeCallSchema.parse(input);
      const host = seam.host(parsed.hostId);
      if (!host) throw new KodaError('rpc.forbidden');
      const { replay } = parsed;
      const call: HomeCall = {
        ...parsed,
        replay: replay && {
          ...replay,
          recordedAt: Math.max(0, Math.min(clock.now(), replay.recordedAt - host.clockAhead)),
        },
      };
      const before = calls.find(call.hostId, call.callId);
      if (before) {
        // The answer was lost with the link, and its caller went on without the worker (L19 §5.4).
        const { answer } = before;
        if (
          answer.status === 'worker' &&
          call.replay &&
          howItRuns(call, callerOf(call)) !== 'waits'
        )
          db.write((tx) => seam.detach(tx, call.hostId, call.callId));
        return before.answer;
      }
      // Between the parts of an effect that is not one transaction, the same call may have ended.
      const once = (tx: WriteTx, work: () => Done) =>
        calls.find(call.hostId, call.callId)?.answer ?? store(tx, call, work());
      try {
        if (!ALONE.has(call.tool)) return db.write((tx) => once(tx, () => apply(tx, call)));
        const done = await alone(call);
        return db.write((tx) => once(tx, () => done));
      } catch (error) {
        const done = refusal(call, error);
        return db.write((tx) => once(tx, () => done));
      }
    },

    /** "Apply now", "Run it now" and "Discard" (L24b `hosts.resolveDeferred`). */
    async resolve(
      hostId: string,
      callId: string,
      action: 'apply' | 'discard',
      by: Principal,
    ): Promise<HomeAnswer> {
      const waiting = () => {
        const stored = calls.find(hostId, callId);
        if (stored?.outcome !== 'needs_user' || !stored.payload)
          throw new KodaError('host.deferred_not_found');
        return stored.payload;
      };
      const call = waiting();
      if (action === 'discard')
        return db.write((tx) =>
          store(tx, waiting(), { outcome: 'discarded', answer: { status: 'discarded' } }),
        );
      // A refusal goes to the person, and the call keeps waiting.
      if (!ALONE.has(call.tool)) return db.write((tx) => store(tx, call, apply(tx, waiting(), by)));
      const done = await alone(call, true);
      return db.write((tx) => store(tx, waiting(), done));
    },

    workerResult: home.workerResult,
  };
}

export type Home = ReturnType<typeof createHome>;
