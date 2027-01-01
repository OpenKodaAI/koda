import type * as z from 'zod';
import type { ToolClass } from '@koda/contracts/entities/tool';
import type { ComputerKind } from '@koda/contracts/views/computer';
import { isKodaError, KodaError } from '../../kernel';
import {
  DEFAULT_MAX_RESULT_TOKENS,
  defineTool,
  toolDigest,
  canonicalJson,
  type AnyToolSpec,
  type Recheck,
  type ToolCtx,
  type ToolResult,
  type ToolSpec,
} from '../../tools';
import { CLASS_RULES } from '../facts/classify';
import { explained } from './explain';
import { ACTION_MS, CALL_TIMEOUT, within } from './limits';
import type { PageMemories } from './page-memory';
import { logged, planOf, type Performing, type Plan, type Plans } from './plan';
import type { ComputerToolDeps } from './ports';

type Operation = Awaited<ReturnType<NonNullable<ToolSpec['operation']>>>;

/** What every tool of this folder shares. */
export interface Env extends ComputerToolDeps {
  memories: PageMemories;
  plans: Plans;
}

export interface ComputerToolSpec<I> {
  name: string;
  kind: ComputerKind;
  description: string;
  input: z.ZodType<I>;
  /** Every class that a call can get. */
  listed: readonly ToolClass[];
  view?: Partial<AnyToolSpec['view']>;
  target?: (input: I) => string;
  acceptsSecretRefs?: ToolSpec<I>['acceptsSecretRefs'];
  /** Reads the page. An error becomes the answer to the model, and nobody is asked. */
  plan(input: I, ctx: ToolCtx): Promise<Plan>;
}

const liveOf = (env: Env, runId: string, kind: ComputerKind) =>
  env.sessions.live({ runId }).find((session) => session.kind === kind);

/** A call that cannot be done. It only reads, so L09 has nothing to ask about it. */
function refusal(kind: ComputerKind, error: unknown): Plan {
  const known = explained(error);
  return planOf({
    kind,
    class: 'observe',
    name: 'refused',
    target: known.code,
    declared: ['read'],
    binding: known.code,
    perform: () => Promise.reject(known),
  });
}

async function perform(env: Env, plan: Plan, ctx: ToolCtx, check: Recheck): Promise<ToolResult> {
  if (plan.name === 'refused') return plan.perform({ ctx, check, step: undefined as never });
  const rule = CLASS_RULES[plan.class];
  const session = liveOf(env, ctx.runId, plan.kind);
  // The answer holds for the session of the question. A new one starts without it.
  if (session && rule.grant && !plan.unnamed && env.sessionAnswer(ctx.stepId))
    env.facts.grant(session.id, {
      class: plan.class,
      ...(plan.domain ? { domain: plan.domain } : {}),
    });
  const act = (work: (run: Performing) => Promise<ToolResult>, log = logged(plan)) =>
    env.queue.run(ctx.runId, plan.kind, ctx.signal, async () => {
      const { id } = await env.sessions.open({
        actor: env.actorOf(ctx.runId),
        kind: plan.kind,
        driver: plan.kind === 'browser' ? 'playwright' : 'generic',
        signal: ctx.signal,
      });
      return env.sessions.act(id, {
        ...log,
        stepId: ctx.stepId,
        run: (step) => work({ ctx, step, check }),
      });
    });
  try {
    if (!plan.wait) {
      const work = () => act(plan.perform);
      return await (plan.around?.(ctx, work) ?? work());
    }
    if (!session) throw new KodaError('computer.ended');
    const first = await plan.wait(ctx, session.id);
    const look = { class: 'observe', name: 'snapshot', params: {} } as const;
    const after = await act(plan.perform, look).catch((error: unknown) => {
      throw explained(error, first);
    });
    return { ...after, text: `${first}\n${after.text ?? ''}` };
  } catch (error) {
    const said = isKodaError(error) ? error.detail : undefined;
    const known = explained(error);
    if (known.code !== 'browser.stale_ref' || !plan.changed || ctx.signal.aborted) throw known;
    try {
      const { changed } = plan;
      return await act((run) => changed(run, said), {
        class: 'observe',
        name: 'snapshot',
        params: {},
      });
    } catch {
      throw known;
    }
  }
}

function toOperation(env: Env, plan: Plan, ctx: ToolCtx): Operation {
  const { runId } = ctx;
  return {
    binding: toolDigest(canonicalJson(JSON.parse(JSON.stringify(plan.binding ?? null)))),
    target: plan.target,
    declared: plan.declared,
    facts: {
      urls: [...plan.urls],
      // L09 calls it at each decision, because a grant or a new source changes it (R4588).
      computer: () => {
        const now = env.facts.facts({
          runId,
          kind: plan.kind,
          class: plan.class,
          ...(plan.domain ? { domain: plan.domain } : {}),
          escalation: plan.escalation,
        });
        const always = CLASS_RULES[plan.class].asks === 'always' || plan.unnamed;
        return {
          ownObservationOnly: now.computerOwnObservationOnly,
          askAlways: now.askEveryAction || always,
          granted: now.granted && !always,
          grantOffered: now.grantOffered && !always,
        };
      },
    },
    perform: (at, check) => perform(env, plan, at, check),
  };
}

/** A tool of L23 §3.2 in the shape of L08. */
export function computerTool<I>(env: Env, spec: ComputerToolSpec<I>): AnyToolSpec {
  const { kind, plan: make } = spec;
  return defineTool<I, unknown>({
    name: spec.name,
    group: kind === 'browser' ? 'browser' : 'computer',
    origin: 'native',
    description: spec.description,
    input: spec.input,
    classes: () => Promise.resolve(spec.listed),
    listedClasses: spec.listed,
    // The session records what it saw, with its own id as the source (L23 §5.5).
    taints: false,
    timeout: CALL_TIMEOUT,
    maxResultTokens: DEFAULT_MAX_RESULT_TOKENS + 1_000,
    concurrency: 'serial',
    deferred: false,
    view: {
      kind: 'tool',
      labelKey: 'tool.label.used',
      activityKey: 'tool.activity.using',
      ...(spec.target ? { target: spec.target } : {}),
      ...spec.view,
    },
    available: ({ runId }) => env.enabled(kind, runId),
    ...(spec.acceptsSecretRefs ? { acceptsSecretRefs: spec.acceptsSecretRefs } : {}),
    async operation(input, ctx) {
      const kept = env.plans.of(ctx.runId, ctx.stepId);
      if (kept) return toOperation(env, kept, ctx);
      let plan: Plan;
      try {
        plan = await within(env.clock, ACTION_MS, [ctx.signal], () => make(input, ctx));
      } catch (error) {
        if (ctx.signal.aborted && isKodaError(error)) throw error;
        plan = refusal(kind, error);
      }
      env.plans.keep(ctx.runId, ctx.stepId, plan);
      return toOperation(env, plan, ctx);
    },
    execute(_input, ctx) {
      if (!ctx.operation) throw new KodaError('tool.unavailable');
      return ctx.operation();
    },
  });
}
