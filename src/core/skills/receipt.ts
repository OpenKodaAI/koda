import * as z from 'zod';
import { SkillIdSchema } from '@koda/contracts/entities/skills';
import { KodaError } from '../kernel';
import type { WriteTx } from '../db';
import type { SkillResult } from './ports';
import type { Context } from './records';
import { hash } from './files';
import type { Request } from './write-request';

const outcome = z.strictObject({
  skill_id: SkillIdSchema,
  version: z.int().positive().optional(),
  status: z.enum(['created', 'pending_approval']),
});
const HOUR = 3_600_000;

function limits(ctx: Context, request: Request) {
  const count = ctx.db.conn
    .prepare('select count(*) from skill_writes where run_id=?')
    .pluck()
    .get(request.runId) as number;
  if (count >= 10) throw new KodaError('skill.limit_reached');
  // The surrounding hours bound the index scan even on a local day with a DST transition.
  const stamp = new Intl.DateTimeFormat('en-CA', { timeZone: ctx.timezone() });
  const now = ctx.clock.now();
  const times = ctx.db.conn
    .prepare(
      'select requested_at from skill_writes where agent_id=? and requested_at between ? and ?',
    )
    .pluck()
    .all(request.agentId, now - 26 * HOUR, now + 26 * HOUR) as number[];
  const today = stamp.format(now);
  if (times.filter((at) => stamp.format(at) === today).length >= 50)
    throw new KodaError('skill.limit_reached');
}

export function receipt(ctx: Context, request: Request) {
  // A run on a host asks again after a cut, and by then more may be known about it (L24b §5.19).
  const { op, input } = request;
  const ofHost = request.sources?.some((source) => source.startsWith('host:'));
  const digest = hash(JSON.stringify(ofHost ? { op, input } : request));
  const { agentId, runId, callId } = request;
  return {
    beforeWrite() {
      const prior = ctx.db.conn
        .prepare('select input_hash digest,result from skill_writes where run_id=? and call_id=?')
        .get(runId, callId) as { digest: string; result: string } | undefined;
      if (!prior) {
        limits(ctx, request);
        return undefined;
      }
      if (prior.digest !== digest) throw new KodaError('db.conflict');
      const { version, ...out } = outcome.parse(JSON.parse(prior.result));
      return version === undefined ? out : { ...out, version };
    },
    save(tx: WriteTx, result: SkillResult) {
      tx.conn
        .prepare(
          'insert into skill_writes(run_id,call_id,agent_id,input_hash,result,requested_at) values(?,?,?,?,?,?)',
        )
        .run(
          runId,
          callId,
          agentId,
          digest,
          JSON.stringify(outcome.parse(result)),
          ctx.clock.now(),
        );
      return result;
    },
  };
}
