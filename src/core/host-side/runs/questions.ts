import { principalKind, type Principal } from '@koda/contracts/principal';
import type { Db } from '../../db';
import { isKodaError, KodaError } from '../../kernel';
import type { HostRunsDeps } from './ports';

/**
 * The answers to questions that agents of a desktop asked on this host (L24b §3.2, R4902). The
 * first one counts, and the same one again is the same answer.
 */

type Answer = Parameters<HostRunsDeps['questions']['answer']>[0];
type Outcome = 'applied' | 'expired' | 'already_answered';

export function createLinkQuestions({
  db,
  questions,
}: Pick<HostRunsDeps, 'questions'> & { db: Db }) {
  const mine = db.conn.prepare(
    `select 1 from agent_inputs i join runs r on r.id = i.run_id
       join link_runs l on l.run_id = r.root_run_id where i.id = ?`,
  );

  return {
    async answer({
      answeredBy,
      ...input
    }: Answer & { answeredBy: Principal }): Promise<{ outcome: Outcome }> {
      if (!mine.get(input.requestId)) throw new KodaError('tool.input_not_pending');
      // The desktop speaks for its person and for the devices that are paired with it.
      if (!['local-desktop', 'device'].includes(principalKind(answeredBy)))
        throw new KodaError('rpc.forbidden');
      if (questions.isAnswer(input, answeredBy)) return { outcome: 'applied' };
      try {
        await questions.answer(input, answeredBy);
        return { outcome: 'applied' };
      } catch (error) {
        const code = isKodaError(error) ? error.code : undefined;
        if (code === 'tool.input_already_answered') return { outcome: 'already_answered' };
        if (code === 'tool.input_not_pending') return { outcome: 'expired' };
        throw error;
      }
    },
  };
}
