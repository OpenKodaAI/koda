import { isId } from '@koda/contracts/ids';
import type { ListeningCall } from '../../engine';
import type { ModelPolicy } from '../../model-policy';
import type { RoleCalls } from './m6-role-call';
import type { Kernel } from './types';

/**
 * Who answers a message that names nobody, as one role call (L19 §5.1.1, L04 §5.8 role `fast`).
 * The model comes from the reach of the lead's own one, which would read the same words anyway. It
 * has the purpose `routing` on the ledger and counts for the run of the lead.
 */

const ANSWER_MAX = 64;

export function listeningOf(
  k: Pick<Kernel, 'db'>,
  deps: {
    roleCalls: () => Pick<RoleCalls, 'oneShot'>;
    policy: Pick<ModelPolicy, 'resolveRole'>;
  },
): (input: ListeningCall) => Promise<string | null> {
  const run = k.db.conn.prepare<
    [string],
    { conversation_id: string; session_id: string; agent_id: string; model_id: string }
  >('select conversation_id, session_id, agent_id, model_id from runs where id = ?');
  return async ({ runId, system, prompt, signal }) => {
    const row = run.get(runId);
    if (!row || !isId('agt', row.agent_id)) return null;
    const { agent_id: agentId, model_id: forModelId } = row;
    const role = deps.policy.resolveRole('fast', { forModelId, agentId });
    if (!role) return null;
    const { text } = await deps.roleCalls().oneShot(
      {
        modelId: role.modelId,
        purpose: 'routing',
        system,
        prompt,
        maxOutputTokens: ANSWER_MAX,
        signal,
        attribution: {
          agentId,
          runId,
          rootRunId: runId,
          conversationId: row.conversation_id,
          sessionId: row.session_id,
        },
      },
      { forModelId, role },
    );
    return text;
  };
}
