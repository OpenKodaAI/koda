import type { AnyToolSpec } from '../../tools';
import { actTools } from './browser-act';
import { fileTools } from './browser-files';
import { lookTools } from './browser-look';
import { secretTool } from './browser-secret';
import { desktopTool } from './desktop';
import type { Env } from './operation';
import { createPageMemories, type PageMemories } from './page-memory';
import { personTool } from './person';
import { createPlans, logged } from './plan';
import type { ComputerToolDeps } from './ports';

export { TAKEOVER_KINDS } from './person';
export { createPageMemories, type PageMemories } from './page-memory';
export type { ComputerToolDeps, UploadFile, UploadFiles } from './ports';

export interface ComputerTools {
  specs: readonly AnyToolSpec[];
  /** The person said no to this call. It goes into the session log, and nothing was done. */
  denied(runId: string, stepId: string): void;
  /** After the end of a run or of its session. */
  forget(runId: string): void;
}

/** The tools of L23 §3.2. `memories` also covers the fields of a page in its pictures. */
export function createComputerTools(
  deps: ComputerToolDeps,
  memories: PageMemories = createPageMemories(() => undefined),
): ComputerTools {
  const plans = createPlans();
  const env: Env = { ...deps, memories, plans };
  return {
    specs: [
      ...lookTools(env),
      ...actTools(env),
      secretTool(env),
      ...fileTools(env),
      personTool(env),
      desktopTool(env),
    ],
    denied(runId, stepId) {
      const plan = plans.of(runId, stepId);
      const session = deps.sessions.live({ runId }).find(({ kind }) => kind === plan?.kind);
      if (plan && session) deps.sessions.denied(session.id, { ...logged(plan), stepId });
    },
    forget: plans.forget,
  };
}
