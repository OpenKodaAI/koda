import * as z from 'zod';
import { ReasonCodeSchema } from '@koda/contracts/entities/guardrails';
import { idSchema } from '@koda/contracts/schemas/ids';
import { KodaError } from '../kernel';
import type { WriteTx } from '../db';
import type { MemoryDeps } from './ports';
import { agent } from './rows';

export const Recorded = z.strictObject({
  taint: z.enum(['clean', 'exposed', 'tainted']),
  sources: z.array(z.string().max(200)).max(50),
  instructionSource: z.enum(['external', 'owner', 'agent']),
  mode: z.enum(['plan', 'ask', 'auto-edit', 'full-access']),
  chainDepth: z.int().nonnegative(),
  unattended: z.boolean(),
});
export const WriteCall = z.strictObject({
  runId: idSchema('run'),
  messageId: idSchema('msg'),
  callId: z.string().min(1).max(256),
  recorded: Recorded.optional(),
  askReasons: z.array(ReasonCodeSchema).min(1).max(16).exactOptional(),
  signal: z.instanceof(AbortSignal).optional(),
});
export type Call = z.input<typeof WriteCall>;
export function runFacts(d: MemoryDeps, runId: string, recorded?: z.output<typeof Recorded>) {
  const run = d.db.conn
    .prepare(
      `SELECT agent_id agentId,session_id sessionId,conversation_id conversationId,
 instruction_source instructionSource,unattended,permission_mode mode,chain_depth chainDepth FROM runs WHERE id=?`,
    )
    .get(runId) as
    | {
        agentId: string;
        sessionId: string;
        conversationId: string;
        instructionSource: string;
        unattended: number;
        mode: string;
        chainDepth: number;
      }
    | undefined;
  if (!run) throw new KodaError('run.not_found');
  const owner = agent(d.db.conn, run.agentId);
  const state = d.taint.state(run.sessionId);
  const external =
    run.instructionSource === 'external' || recorded?.instructionSource === 'external';
  const tainted = external || state === 'tainted' || recorded?.taint === 'tainted';
  const exposed = state === 'exposed' || recorded?.taint === 'exposed';
  return {
    ...run,
    runId,
    owner,
    external,
    tainted,
    exposed,
    unattended: !!run.unattended || !!recorded?.unattended,
  };
}
export type Facts = ReturnType<typeof runFacts>;

export function charge(d: MemoryDeps, tx: WriteTx | null, run: Facts, settling = false) {
  const date = d.dayOf(d.clock.now());
  for (const [key, cap] of [
    ['memory.run.' + run.runId, 20],
    ['memory.day.' + run.agentId + '.' + date, 200],
  ] as const) {
    const count = d.meta.get(key) ?? 0;
    if (typeof count !== 'number' || count < 0 || count + (settling ? 0 : 1) > cap)
      throw new KodaError('memory.limit_reached');
    if (!settling && tx) d.meta.set(tx, key, count + 1);
  }
}
