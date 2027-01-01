import type { Principal } from '@koda/contracts/principal';
import type { KodaInputs, KodaOutputs } from '@koda/contracts/rpc';
import type { ToolsFacade } from '../../tools';
import { notImplemented, type Implementer, type MaybePromise } from './shared';

/** Package U (L08 §3.2): answers an `ask_user` / `request_decision` request (`core/tools/ui`). */
export interface ToolInputsFacade {
  answer(
    input: KodaInputs['toolInputs']['answer'],
    principal: Principal,
  ): MaybePromise<KodaOutputs['toolInputs']['answer']>;
}

export type { ToolsFacade };

/**
 * Packages T and U (L08 M3): `tools.*`, `toolCalls.*`, `shellJobs.*` (T, served by the tools
 * module's facade) and `toolInputs.answer` (U, agent inputs).
 */
export function toolsRoutes(
  os: Implementer,
  tools: ToolsFacade | undefined,
  toolInputs: ToolInputsFacade | undefined,
) {
  const t = tools?.tools;
  const c = tools?.toolCalls;
  const j = tools?.shellJobs;
  return {
    tools: {
      list: os.tools.list.handler(t ? ({ input }) => t.list(input) : notImplemented('tools.list')),
      get: os.tools.get.handler(t ? ({ input }) => t.get(input.name) : notImplemented('tools.get')),
      forSession: os.tools.forSession.handler(
        t ? ({ input }) => t.forSession(input.sessionId) : notImplemented('tools.forSession'),
      ),
      setOverride: os.tools.setOverride.handler(
        t
          ? ({ input, context }) =>
              t.setOverride({
                principal: context.principal,
                name: input.name,
                enabled: input.enabled,
                classes: input.classes,
                deferred: input.deferred,
              })
          : notImplemented('tools.setOverride'),
      ),
    },
    toolCalls: {
      get: os.toolCalls.get.handler(
        c ? ({ input }) => c.get(input.stepId) : notImplemented('toolCalls.get'),
      ),
      output: os.toolCalls.output.handler(
        c
          ? ({ input }) => c.output(input.stepId, input.offset, input.limit)
          : notImplemented('toolCalls.output'),
      ),
    },
    shellJobs: {
      list: os.shellJobs.list.handler(
        j ? ({ input }) => j.list(input.sessionId, input.cursor) : notImplemented('shellJobs.list'),
      ),
      kill: os.shellJobs.kill.handler(
        j ? ({ input }) => j.kill(input.jobId) : notImplemented('shellJobs.kill'),
      ),
      output: j
        ? os.shellJobs.output.handler(async function* ({ input, signal }) {
            yield* j.output(input.jobId, input.after, signal ?? new AbortController().signal);
          })
        : os.shellJobs.output.handler(notImplemented('shellJobs.output')),
    },
    toolInputs: {
      answer: os.toolInputs.answer.handler(
        toolInputs
          ? ({ input, context }) => toolInputs.answer(input, context.principal)
          : notImplemented('toolInputs.answer'),
      ),
    },
  };
}
