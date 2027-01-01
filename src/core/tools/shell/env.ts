import { buildChildEnv, type SecretRedactor } from '../../secrets';
import type { ToolCtx } from '../registry/spec';
import { SHELL_TERM } from './shell';

/**
 * The agent shell's environment (L08 §5.10, L03 §5.5): built from nothing with the `agent-shell`
 * row, plus `PAGER=cat`, `GIT_PAGER=cat`, `GIT_TERMINAL_PROMPT=0`, `TERM` and `TMPDIR` = the run
 * temp dir. User variables pass L03's secret-name check (`env.secret_name`).
 */
export function shellChildEnv(deps: {
  source: Readonly<Record<string, string | undefined>>;
  platform: string;
  redactor: SecretRedactor;
}) {
  return (
    ctx: ToolCtx,
    userVars: Readonly<Record<string, string>>,
    /** Of a person, for the machine of the run. A secret is one that the person named. */
    given: Readonly<Record<string, string>> = {},
  ): Record<string, string> => {
    const set = {
      TMPDIR: ctx.scope.tempDir,
      PAGER: 'cat',
      GIT_PAGER: 'cat',
      GIT_TERMINAL_PROMPT: '0',
      TERM: SHELL_TERM,
      KODA_AGENT: ctx.agentId,
      KODA_RUN: ctx.runId,
    };
    // What Koda sets for the shell stays, also when a person has a variable of that name.
    const declared = Object.entries(given).filter(([name]) => !Object.hasOwn(set, name));
    return buildChildEnv({
      consumer: 'agent-shell',
      source: deps.source,
      platform: deps.platform,
      set,
      userVars,
      serverEnv: Object.fromEntries(declared),
      redactor: deps.redactor,
    });
  };
}
