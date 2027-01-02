import { createHash } from 'node:crypto';
import * as z from 'zod';
import type { RuntimeToolView } from '@koda/contracts/entities/runtime';
import type { ToolClass } from '@koda/contracts/entities/tool';
import type { Db } from '../../db';
import type { Decision, DecisionInput, Guardrails, Taint } from '../../guardrails';
import { KodaError, type Clock, type IdGenerator } from '../../kernel';
import { canonicalJson, type ToolCallRequest, type ModelToolDefinition } from '../../tools';
import { operationInput, permissionPrompts } from './prompts';
import { runtimeWrites } from './writes';
import type { ExternalStart, ExternalTurn, ExternalKind } from '../ports';
import {
  kindOf,
  ruleName,
  riskClasses,
  requestFacts,
  requestSchema,
  rowView,
  bridged,
  UNKNOWN,
  type RequestInput,
} from './requests';

type Callback<T> = (
  start: ExternalStart,
  turn: ExternalTurn,
  request: RequestInput,
  signal: AbortSignal,
) => Promise<T>;
export interface MediationDeps {
  db: Db;
  ids: IdGenerator;
  clock: Clock;
  guardrails: Guardrails;
  taint: Taint;
  active(start: ExternalStart, turn: ExternalTurn, pid: number): boolean;
  audit(input: DecisionInput, decision: Decision, callId: string, view: RuntimeToolView): void;
  ask(
    input: DecisionInput,
    decision: Decision,
    signal: AbortSignal,
    callId: string,
    view: RuntimeToolView,
  ): Promise<boolean>;
  settle?(stepId: string, callId: string, allowed: boolean): boolean;
  relay?(turn: ExternalTurn, callId: string): void;
  definitions(start: ExternalStart, turn: ExternalTurn): readonly ModelToolDefinition[];
  run(call: ToolCallRequest, signal: AbortSignal): Promise<unknown>;
  clientTool: Callback<unknown>;
  classes(name: string): readonly ToolClass[] | undefined;
}
const denied = () => new KodaError('runtime.blocked_by_policy');
const digest = (args: unknown) => createHash('sha256').update(canonicalJson(args)).digest('hex');
/** What the model reads of a call, and whether the call did what it asked. */
const answerSchema = z.object({ ok: z.boolean(), text: z.string() });
export type RuntimeAnswer = z.output<typeof answerSchema>;
async function untilAborted<T>(work: Promise<T>, signal: AbortSignal) {
  let abort: () => void = () => undefined;
  const interrupted = new Promise<never>((_, reject) => {
    abort = () => reject(denied());
  });
  if (signal.aborted) abort();
  else signal.addEventListener('abort', abort, { once: true });
  try {
    return await Promise.race([work, interrupted]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}
export function createRuntimeMediation(d: MediationDeps) {
  const classify = (kind: ExternalKind, tool: string, input: unknown) =>
    riskClasses(kind, tool, input, d.classes);
  /**
   * What the call would touch. A call of a known tool whose input has another shape than Koda reads
   * is treated as a tool that Koda does not know: the person is asked, instead of nobody (R5856).
   */
  async function read(
    start: ExternalStart,
    kind: ExternalKind,
    tool: string,
    input: Record<string, unknown>,
  ) {
    const classes = classify(kind, tool, input);
    try {
      return { classes, facts: await requestFacts(start, tool, input, classes), readable: true };
    } catch (error) {
      if (!(error instanceof z.ZodError)) throw error;
      return { classes: [...UNKNOWN], facts: {}, readable: false };
    }
  }
  function assertActive(
    start: ExternalStart,
    turn: ExternalTurn,
    pid: number,
    signal: AbortSignal,
  ) {
    if (
      signal.aborted ||
      turn.signal.aborted ||
      start.signal.aborted ||
      !d.active(start, turn, pid)
    )
      throw denied();
  }
  const prompts = permissionPrompts();
  const writes = runtimeWrites({ ...d, assertActive });
  type Phase = 'direct' | 'hook' | 'prompt';
  const review = async (
    phase: Phase,
    ...[start, turn, raw, parent]: Parameters<Callback<boolean>>
  ): Promise<boolean | 'ask'> => {
    let open: { stepId: string; callId: string } | undefined;
    const deadline = new AbortController();
    const cancel = d.clock.setTimer(10_000, () => deadline.abort());
    const signal = AbortSignal.any([parent, start.signal, turn.signal, deadline.signal]);
    try {
      const { pid, callId, tool, input } = requestSchema.parse(raw);
      assertActive(start, turn, pid, signal);
      const kind = kindOf(start);
      const name = bridged(kind, tool, input);
      if (name !== undefined && !d.definitions(start, turn).some((def) => def.name === name))
        return false;
      const { classes, facts, readable } = await untilAborted(
        read(start, kind, tool, input),
        signal,
      );
      if (name !== undefined) {
        assertActive(start, turn, pid, signal);
        if (!d.definitions(start, turn).some((def) => def.name === name)) return false;
        // Koda decides about its own tool when the call arrives. A CLI that asks as well, as Claude
        // Code does in its plan mode, gets the same answer twice (R5850).
        d.relay?.(turn, callId);
        return true;
      }
      const request: DecisionInput = {
        runId: turn.runId,
        stepId: d.ids.next('stp'),
        sessionId: start.sessionId,
        agentId: start.agentId,
        toolName: ruleName(kind, tool, input, readable),
        classes,
        argsDigest: digest(operationInput(kind, input)),
        args: input,
        // The current CLI launchers never install a Koda sandbox around the peer.
        facts: { ...facts, unconfinedRuntime: true },
      };
      assertActive(start, turn, pid, signal);
      const decision = d.guardrails.decide(request);
      cancel();
      const operation = { start, pid, digest: digest({ tool, input, classes, facts, decision }) };
      if (phase === 'hook' && decision.decision === 'ask')
        return prompts.defer(turn, callId, operation);
      if (phase === 'prompt' && !prompts.claim(turn, callId, operation)) return false;
      open = { stepId: request.stepId, callId };
      const view = rowView(request.toolName, classes, facts, input);
      if (decision.decision !== 'ask') {
        const { facts: _facts, ...safe } = request;
        d.audit({ ...safe, args: {} }, decision, callId, view);
      }
      if (decision.decision === 'deny') return false;
      if (decision.decision === 'ask' && !(await approved())) return false;
      assertActive(start, turn, pid, signal);
      const released = d.settle?.(request.stepId, callId, true) ?? true;
      open = undefined;
      if (released)
        writes.track(turn, callId, {
          start,
          pid,
          paths: facts.paths?.filter((p) => p.access === 'write').map((p) => p.path) ?? [],
          tainted: decision.taint === 'tainted',
        });
      return released;

      async function approved() {
        const reviewed = digest({ request, decision });
        if (!(await untilAborted(d.ask(request, decision, signal, callId, view), signal)))
          return false;
        assertActive(start, turn, pid, signal);
        const latest = await untilAborted(read(start, kind, tool, input), signal);
        if (reviewed !== digest({ request, decision }) || digest(latest.facts) !== digest(facts))
          return false;
        assertActive(start, turn, pid, signal);
        const check = d.guardrails.decide({ ...request, dispatchRecheck: true });
        return (
          check.decision === 'allow' ||
          (check.decision === 'ask' && digest(check) === digest(decision))
        );
      }
    } catch {
      return false;
    } finally {
      cancel();
      if (open) d.settle?.(open.stepId, open.callId, false);
    }
  };
  const call: Callback<RuntimeAnswer> = async (start, turn, raw, parent) => {
    const signal = AbortSignal.any([parent, turn.signal, start.signal]);
    const { tool, input, pid, callId } = requestSchema.parse(raw);
    assertActive(start, turn, pid, signal);
    if (!d.definitions(start, turn).some((def) => def.name === tool))
      throw new KodaError('tool.not_found');
    // The CLI's own notice of this call gives way to the row that Koda writes.
    d.relay?.(turn, callId);
    const output = await d.run(
      {
        runId: turn.runId,
        stepId: d.ids.next('stp'),
        sessionId: start.sessionId,
        agentId: start.agentId,
        providerCallId: digest([turn.runId, callId]),
        toolName: tool,
        args: input,
      },
      signal,
    );
    assertActive(start, turn, pid, signal);
    return answerSchema.parse(output);
  };
  const clientTool: Callback<unknown> = async (start, turn, raw, parent) => {
    const signal = AbortSignal.any([parent, turn.signal, start.signal]);
    const request = requestSchema.parse(raw);
    assertActive(start, turn, request.pid, signal);
    // Claude Code asks with a tool of its own, and the form of Koda takes the place of its row. The
    // others ask with a request, whose id names no call.
    if (start.installation === 'claude-cli') d.relay?.(turn, request.callId);
    const result = await d.clientTool(start, turn, request, signal);
    assertActive(start, turn, request.pid, signal);
    return result;
  };
  return {
    permission: async (...args: Parameters<Callback<boolean>>) =>
      (await review('direct', ...args)) === true,
    hook: (...args: Parameters<Callback<boolean>>) => review('hook', ...args),
    prompt: async (...args: Parameters<Callback<boolean>>) =>
      (await review('prompt', ...args)) === true,
    clientTool,
    finished: writes.finished,
    riskClasses: classify,
    call,
    tools(start: ExternalStart, turn: ExternalTurn, pid: number) {
      assertActive(start, turn, pid, turn.signal);
      return d.definitions(start, turn);
    },
  };
}
export type RuntimeMediation = ReturnType<typeof createRuntimeMediation>;
