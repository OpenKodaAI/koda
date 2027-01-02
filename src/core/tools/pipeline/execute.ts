import type { Clock } from '../../kernel';
import { asKodaError } from '../../kernel';
import type { KodaError } from '../../kernel';
import type { SecretRedactor } from '../../secrets';
import type { AbortCause, ToolScope, ToolSessionLog } from '../ports';
import type { ToolResult, UntrustedMark } from '../registry/spec';
import { MAX_STORED_BYTES } from '../truncate/truncate';
import type { PreparedCall } from './prepare';

/**
 * Step 6 of L08 §5.3: run the executor with an `AbortSignal` fired by the timeout or by the run's
 * signal (stop, kill switch, quit drain; never a steer). Live output passes the streaming
 * redactor (`redactor.stream(stepId)`, core6#11) and is coalesced into `tool.output` deltas every
 * 50 ms; what was emitted is kept as the output so far.
 */

export const OUTPUT_COALESCE_MS = 50;

/**
 * After an abort the pipeline waits this long for the executor to observe it before concluding
 * (adv-m3 tools #10): a timed-out write normally ends inside it, and a process past its SIGTERM is
 * SIGKILLed 3 s later (`KILL_GRACE_MS`), so the model's retry does not overlap it. An executor
 * still running after it stays in `InFlight` until it settles (`run_again` waits for it).
 */
export const ABORT_GRACE_MS = 5_000;

export type ExecOutcome =
  | { kind: 'result'; result: ToolResult; elapsedMs: number }
  | {
      kind: 'error';
      error: KodaError;
      partial: string;
      elapsedMs: number;
      /** What the executor reported about the output so far (adv-m3 tools #5). */
      untrusted: UntrustedMark | null;
    }
  | {
      kind: 'aborted';
      cause: AbortCause | 'timeout';
      partial: string;
      elapsedMs: number;
      untrusted: UntrustedMark | null;
      /** A call of the desktop that its owner refused: nothing came of it (L24b §5.20). */
      refused?: true;
    };

/**
 * Executors that have not settled yet (a call that outlived its abort), by step id and by what
 * they touch: the paths of a file tool and the tool's target (a shell's command line, a URL), so
 * a later call — the model's retry has a new step id — that would touch the same thing waits for
 * the hung one instead of overlapping it (adv-m3 round 2 tools #10).
 */
export interface InFlight {
  /** Resolves when the step's executor has settled (at once when none is running). */
  settled(stepId: string): Promise<void>;
  running(stepId: string): boolean;
  add(stepId: string, done: Promise<unknown>, keys?: readonly string[]): void;
  /** Resolves when every executor touching any of `keys` has settled; `null` when none runs. */
  touching(keys: readonly string[]): Promise<void> | null;
}

/** What a call touches, as `InFlight` keys: its resolved paths and its tool's target. */
export function touchKeys(prepared: PreparedCall): string[] {
  const keys = (prepared.facts.paths ?? []).map((p) => `path:${p.path}`);
  if (prepared.target !== null) keys.push(`target:${prepared.spec.name}:${prepared.target}`);
  return keys;
}

export function createInFlight(): InFlight {
  const map = new Map<string, { settled: Promise<void>; keys: readonly string[] }>();
  return {
    settled: (stepId) => map.get(stepId)?.settled ?? Promise.resolve(),
    running: (stepId) => map.has(stepId),
    add(stepId, done, keys = []) {
      const settled = done.then(
        () => undefined,
        () => undefined,
      );
      const entry = { settled, keys };
      map.set(stepId, entry);
      void settled.then(() => {
        if (map.get(stepId) === entry) map.delete(stepId);
      });
    },
    touching(keys) {
      if (keys.length === 0) return null;
      const wanted = new Set(keys);
      const busy = [...map.values()].filter((e) => e.keys.some((k) => wanted.has(k)));
      return busy.length === 0
        ? null
        : Promise.all(busy.map((e) => e.settled)).then(() => undefined);
    },
  };
}

export interface ExecDeps {
  clock: Clock;
  log: ToolSessionLog;
  redactor: SecretRedactor;
  inFlight?: InFlight;
  limits?: { waitedMs?(runId: string): number };
}

function causeOf(reason: unknown): AbortCause {
  return reason === 'kill' || reason === 'quit' || reason === 'drain' ? reason : 'stop';
}

const isRefused = ({ unknownSet }: PreparedCall, error: unknown): boolean =>
  unknownSet === 'home-effect' && asKodaError(error).code === 'guardrail.denied';

export async function executeCall(
  deps: ExecDeps,
  call: { runId: string; stepId: string; sessionId: string; agentId: string },
  prepared: PreparedCall,
  scope: ToolScope,
  signal: AbortSignal,
): Promise<ExecOutcome> {
  const started = deps.clock.now();
  const controller = new AbortController();
  let cause: AbortCause | 'timeout' | null = null;
  let abortedAt: number | null = null;
  const abort = (c: AbortCause | 'timeout') => {
    if (cause !== null) return;
    cause = c;
    abortedAt = deps.clock.now();
    controller.abort(c);
  };
  // A tool can have a question for the person while it runs. That time is not the tool's (R5859).
  const waited = () => deps.limits?.waitedMs?.(call.runId) ?? 0;
  const waitedBefore = waited();
  let cancelTimer = () => {};
  const limit = (ms: number) => {
    cancelTimer = deps.clock.setTimer(ms, () => {
      const worked = deps.clock.now() - started - (waited() - waitedBefore);
      if (worked < prepared.timeoutMs) limit(prepared.timeoutMs - worked);
      else abort('timeout');
    });
  };
  limit(prepared.timeoutMs);
  const onParent = () => abort(causeOf(signal.reason));
  if (signal.aborted) onParent();
  else signal.addEventListener('abort', onParent, { once: true });

  const stream = deps.redactor.stream(call.stepId);
  let partial = '';
  let pending = '';
  const timer: { cancel: (() => void) | null } = { cancel: null };
  const flush = () => {
    timer.cancel = null;
    if (pending === '') return;
    deps.log.publishOutput(call.sessionId, call.stepId, pending);
    pending = '';
  };
  const emitOutput = (text: string) => {
    if (partial.length < MAX_STORED_BYTES) partial += text;
    pending += stream.push(text);
    if (timer.cancel === null && pending !== '')
      timer.cancel = deps.clock.setTimer(OUTPUT_COALESCE_MS, flush);
  };

  const aborted = new Promise<'aborted'>((resolve) => {
    if (controller.signal.aborted) resolve('aborted');
    else controller.signal.addEventListener('abort', () => resolve('aborted'), { once: true });
  });
  // The executor may say, while it runs, whether its output so far is untrusted (a shell that
  // runs unsandboxed or reached the network): the error and abort paths wrap and taint with it.
  let probe: (() => UntrustedMark | null) | null = null;
  const markUntrusted = (mark: UntrustedMark | (() => UntrustedMark | null)) => {
    probe = typeof mark === 'function' ? mark : () => mark;
  };
  const reported = (): UntrustedMark | null => {
    try {
      return probe?.() ?? null;
    } catch {
      return { source: prepared.spec.name, origin: prepared.target };
    }
  };
  const ctx = {
    ...call,
    signal: controller.signal,
    approvedPaths: prepared.facts.paths,
    scope,
    clock: deps.clock,
    emitOutput,
    markUntrusted,
  };
  const elapsed = () => deps.clock.now() - started;
  try {
    const run = Promise.resolve()
      .then(() => prepared.spec.execute(prepared.input, ctx))
      .then(
        (result) => ({ ok: true as const, result }),
        (error: unknown) => ({ ok: false as const, error }),
      );
    const first = await Promise.race([run, aborted]);
    if (first === 'aborted' || cause !== null) {
      // Wait (bounded) for the executor to observe the abort: its effect and output end first.
      let cancelGrace: (() => void) | undefined;
      const grace = new Promise<'grace'>((resolve) => {
        cancelGrace = deps.clock.setTimer(ABORT_GRACE_MS, () => resolve('grace'));
      });
      const settled = await Promise.race([run, grace]);
      cancelGrace?.();
      if (settled === 'grace') deps.inFlight?.add(call.stepId, run, touchKeys(prepared));
      return {
        kind: 'aborted',
        cause: cause ?? 'stop',
        partial,
        // The time to the abort (the notice says when Koda ended it), not the grace after it.
        elapsedMs: (abortedAt ?? deps.clock.now()) - started,
        untrusted: reported(),
        ...(settled !== 'grace' && !settled.ok && isRefused(prepared, settled.error)
          ? { refused: true as const }
          : {}),
      };
    }
    if (first.ok) return { kind: 'result', result: first.result, elapsedMs: elapsed() };
    return {
      kind: 'error',
      error: asKodaError(first.error),
      partial,
      elapsedMs: elapsed(),
      untrusted: reported(),
    };
  } finally {
    cancelTimer();
    signal.removeEventListener('abort', onParent);
    pending += stream.end();
    timer.cancel?.();
    flush();
  }
}
