import type { EngineCtx } from '../runs/context';
import type { Requests } from './requests';
import { cut, finalMessage, requestById, workerOfRun } from './worker-rows';

/**
 * The input of a run that no message of a person started (L19 §5.2). The assembler delimits it as
 * untrusted, because agents wrote it.
 */

const RESULT_MAX = 8_000;
const CUT = '\n[The rest was cut.]';

export function payloadOf(ctx: EngineCtx, requests: Requests, runId: string): string | null {
  const key = ctx.db.conn.prepare('select start_key from runs where id = ?').pluck().get(runId);
  if (typeof key !== 'string') return null;
  const [kind, id, round] = key.split(':');
  if (kind === 'transfer') {
    const note = workerOfRun(ctx.db, runId)?.instruction;
    return note ? `The lead passed this request to you with this note:\n${note}` : null;
  }
  if (kind !== 'followup' || !id) return null;
  const request = requestById(ctx.db, id);
  if (!request) return null;
  return requests
    .resultsOf(ctx.db, request, Number(round))
    .map((worker) => {
      const text = finalMessage(ctx.db, worker.run_id)?.text ?? '';
      const answer = text.length > RESULT_MAX ? cut(text, RESULT_MAX - CUT.length) + CUT : text;
      return [
        `## ${worker.name} (${worker.state})`,
        `Asked for: ${worker.instruction}`,
        ...(worker.summary ? [`Summary: ${worker.summary}`] : []),
        ...(answer && answer !== worker.summary ? [`Final message:\n${answer}`] : []),
      ].join('\n');
    })
    .join('\n\n');
}
