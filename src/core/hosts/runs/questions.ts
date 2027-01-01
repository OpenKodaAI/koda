import type { KodaInputs } from '@koda/contracts/rpc';
import type { Principal } from '@koda/contracts/principal';
import type { Db } from '../../db';
import { KodaError } from '../../kernel';
import type { CoreSession } from '../link/ports';

/**
 * The questions of agents on hosts (`ask_user`, `request_decision`, L24b §3.2, R4902). They come
 * with the log of the host. No row of them is kept here, so the log says where an answer goes.
 */

export type QuestionAnswer = KodaInputs['toolInputs']['answer'];

export function createHostQuestions(db: Db) {
  const asked = db.conn
    .prepare(
      `select h.host_id from host_runs h join session_events e on e.run_id = h.run_id
        where h.state = 'accepted' and e.type = 'input.requested'
          and json_extract(e.payload, '$.requestId') = ? limit 1`,
    )
    .pluck();

  return {
    /** The host whose run waits for it. Undefined for a question of this computer. */
    hostOf: (requestId: string) => asked.get(requestId) as string | undefined,

    /** The host decides whether the answer counts. What became of the run comes with its log. */
    async send(
      { call }: CoreSession,
      { requestId, optionId, values }: QuestionAnswer,
      answeredBy: Principal,
    ): Promise<void> {
      const { outcome } = await call.hostlink.inputs.answer({
        ...{ requestId, answeredBy },
        ...(optionId === undefined ? {} : { optionId }),
        ...(values === undefined ? {} : { values }),
      });
      if (outcome === 'applied') return;
      throw new KodaError(
        outcome === 'expired' ? 'tool.input_not_pending' : 'tool.input_already_answered',
      );
    },
  };
}
export type HostQuestions = ReturnType<typeof createHostQuestions>;
