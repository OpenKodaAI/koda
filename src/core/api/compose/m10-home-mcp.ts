import { KodaError } from '../../kernel';
import { createMcpCalls, type HomeCalls, type McpOwner } from '../../hosts';
import type { SecretRedactor } from '../../secrets';
import { prepareHostCall, type DynamicToolSource } from '../../tools';
import type { M3Area } from './m3';
import { originOf } from './m7-host-home';
import type { Kernel } from './types';

/**
 * The MCP servers and integrations of this desktop for the runs on its hosts (L24b §5.20). The
 * rules, the question and the account are the ones of here, and the caller counts as tainted.
 */

/** More than a model reads of one result, and less than a message of the link. */
const RESULT_CHARS = 1_000_000;

export interface HomeMcpParts {
  m3: M3Area;
  dynamic: DynamicToolSource;
  redactor: SecretRedactor;
}

export function homeMcp(
  k: Kernel,
  { m3, dynamic, redactor }: HomeMcpParts,
  calls: Pick<HomeCalls, 'find' | 'save' | 'pending' | 'isServed'>,
) {
  const { policy } = m3.guardrails;
  const { killSwitch, approvals } = m3.safety;
  const origin = originOf(k.db.conn);
  const { registry } = m3.tools;

  const prepare: McpOwner['prepare'] = async (run, { callId, tool, input }) => {
    const { runId, sessionId, agentId } = run;
    const call = {
      ...{ runId, sessionId, agentId, stepId: callId, providerCallId: callId },
      ...{ toolName: tool, args: input },
    };
    const made = await prepareHostCall({ registry, dynamic, redactor }, call);
    // As the pipeline names it: the server, or the account of a connector that has none.
    const [owner = ''] = made.owners;
    const source = `${owner.startsWith('acc_') ? 'integration' : 'mcp'}:${owner}`;
    const { external, unattended } = origin(runId);
    const question = {
      ...made.question,
      recorded: {
        ...{ external, unattended, tainted: true },
        mode: policy.guardrails.effectiveMode(runId),
      },
    };
    let verdict: ReturnType<typeof policy.guardrails.decide> | undefined;
    return {
      ...{ binding: made.binding, owners: made.owners },
      decide(tx, again) {
        verdict = policy.guardrails.decide(
          again ? { ...question, dispatchRecheck: true } : question,
        );
        if (!again || verdict.decision === 'deny')
          policy.guardrails.recordDecision(tx, question, verdict, null);
        return verdict.decision;
      },
      raise(tx) {
        const { details: card, reasonCodes = [] } = verdict ?? {};
        const { rows, ...details } = card ?? { rows: [], external: false, global: false };
        const shown = rows.map((row) => ({ ...row, value: redactor.redact(row.value).text }));
        return approvals.raise(
          {
            ...{ kind: 'tool', hostCall: true, runId, stepId: null },
            details: { ...details, rows: shown },
            options: ['allow-once', 'deny'],
            reasonCodes: [...reasonCodes],
            ...{ toolName: tool, classes: made.classes, target: tool },
          },
          tx,
        ).approvalId;
      },
      async execute() {
        const over = new AbortController();
        const cancel = k.clock.setTimer(made.timeoutMs, () =>
          over.abort(new KodaError('run.outcome_unknown')),
        );
        const off = killSwitch.subscribe((engaged) => {
          if (engaged) over.abort(new KodaError('guardrail.killed'));
        });
        try {
          if (killSwitch.isEngaged()) throw new KodaError('guardrail.killed');
          const { output, text, isError } = await made.execute({
            ...{ runId, sessionId, agentId, stepId: callId, clock: k.clock, signal: over.signal },
            scope: { ...run, cwd: null } as never,
            emitOutput: () => undefined,
          });
          k.db.write((tx) => policy.taint.raise(sessionId, 'tainted', source, tx));
          const words = redactor.redact(typeof output === 'string' ? output : (text ?? '')).text;
          return {
            output: words.slice(0, RESULT_CHARS),
            untrusted: true,
            failed: isError === true,
          };
        } catch (error) {
          throw over.signal.aborted ? over.signal.reason : error;
        } finally {
          cancel();
          off();
        }
      },
    };
  };
  return createMcpCalls({
    ...{ db: k.db, calls, owner: { prepare } },
    logger: k.logger.child({ module: 'host-home' }),
  });
}
