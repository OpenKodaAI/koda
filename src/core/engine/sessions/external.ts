import type { Id } from '@koda/contracts/ids';
import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import { attendedRun } from '../queue/check-run';
import type { RunProvenance } from '../queue/ports';
import { prepareWorkRun } from '../queue/work-run';
import type { EngineCtx } from '../runs/context';
import type { RunAgent } from '../runs/ports';
import {
  parseDelivery,
  type OpenResult,
  threadKey,
  type DeliveryDrop,
  type DeliveryResult,
  type ExternalDelivery,
  type ExternalAuthority,
} from './delivery-input';
import {
  chosenModel,
  closeThreads,
  createThread,
  findThread,
  hostOf,
  keepModel,
  requireAccount,
  refuseThread,
} from './external-thread';
import { createGroupContext } from './group-context';

function provenance(input: ExternalDelivery, source: 'owner' | 'external'): RunProvenance {
  const run = attendedRun('channel', 'system');
  if (input.kind === 'bridge') return { ...run, unattended: true, instructionSource: source };
  return {
    ...run,
    trigger: input.automationId.startsWith('rtn_') ? 'routine' : 'automation',
    principal: input.principal,
    unattended: true,
    instructionSource: source,
    chainDepth: input.chainDepth,
    automationRunId: input.automationRunId,
  };
}

interface Receipt {
  conversationId: Id<'cnv'>;
  runId: Id<'run'>;
  messageId: Id<'msg'>;
}

function replay(tx: WriteTx, key: string, deliveryId: string) {
  return tx.conn
    .prepare(
      `select conversation_id as conversationId,run_id as runId,message_id as messageId
 from engine_external_deliveries where thread_key=? and delivery_id=?`,
    )
    .get(key, deliveryId) as Receipt | undefined;
}

const dropped = (reason: DeliveryDrop) => ({ status: 'dropped', reason }) as const;

export function createExternalDelivery(ctx: EngineCtx) {
  const group = createGroupContext(ctx);

  /** An expected refusal is a result (R4125). An envelope that does not fit its thread throws. */
  function decide<T>(
    raw: ExternalDelivery,
    authority: ExternalAuthority,
    outer: WriteTx | undefined,
    accepted: (tx: WriteTx, input: ExternalDelivery, agent: RunAgent, owner: boolean) => T,
  ) {
    const input = parseDelivery(raw);
    return ctx.inTx(outer, (tx): T | ReturnType<typeof dropped> => {
      const binding = authority.resolve(input);
      if (input.kind === 'bridge') requireAccount(tx, input.accountId, binding?.agentId);
      const killed = ctx.killSwitch.isEngaged();
      if (!binding) {
        if (input.kind === 'bridge' && !killed) group.receive(tx, input);
        return dropped('unpaired');
      }
      if (killed) return dropped('kill-switch');
      const agent = ctx.agents.get(binding.agentId);
      if (!agent) refuseThread();
      if (agent.state === 'archived') return dropped('agent-archived');
      if (binding.allowed !== true) return dropped('audience');
      return accepted(tx, input, agent, binding.owner === true);
    });
  }

  /** Every refusal of a delivery. Nothing is written before `write` runs in the same transaction. */
  function check(tx: WriteTx, input: ExternalDelivery, agent: RunAgent, owner: boolean) {
    const source = input.kind === 'bridge' && owner ? 'owner' : 'external';
    const key = threadKey(input);
    const found = findThread(tx, input, key, agent, source);
    const prior = replay(tx, key, input.deliveryId);
    if (prior) return { status: 'duplicate', ...prior } as const;
    const conversationId = found ?? ctx.ids.next('cnv');
    const model = chosenModel(tx, input);
    if (found) keepModel(tx, found, input, model);
    let rejected = false;
    const deny = (): never => {
      rejected = true;
      throw new KodaError('runtime.blocked_by_policy');
    };
    const create = () => {
      if (!found) createThread(ctx, tx, input, { id: conversationId, key, agent });
    };
    try {
      const write = prepareWorkRun(
        ctx,
        tx,
        {
          ...provenance(input, source),
          agentId: agent.id,
          conversationId,
          session: 'active',
          taint:
            source === 'external' || (input.kind === 'bridge' && input.group) ? ['delivery'] : [],
          message: {
            author: { kind: 'user' },
            blocks: input.text.trim() ? [{ type: 'text', markdown: input.text }] : [],
          },
          idempotencyKey: null,
        },
        {
          ...(found ? {} : { create }),
          delivery: { key, deny, hostId: hostOf(tx, input), ...(model ? { model } : {}) },
        },
      );
      return { status: 'accepted', source, key, conversationId, create, write } as const;
    } catch (error) {
      if (!rejected) throw error;
      return dropped('audience');
    }
  }

  function accept(
    tx: WriteTx,
    input: ExternalDelivery,
    agent: RunAgent,
    owner: boolean,
  ): DeliveryResult {
    const checked = check(tx, input, agent, owner);
    if (checked.status !== 'accepted') return checked;
    const { source, key, conversationId } = checked;
    const { runId, messageId } = checked.write();
    tx.conn
      .prepare(
        `insert into engine_external_deliveries(thread_key,delivery_id,conversation_id,run_id,message_id,instruction_source)
 values(?,?,?,?,?,?)`,
      )
      .run(key, input.deliveryId, conversationId, runId, messageId, source);
    if (input.kind === 'bridge') group.receive(tx, input, runId);
    return { status: 'queued', conversationId, runId, messageId };
  }

  /**
   * The answer `deliver` would give now, with the thread written, so that a bridge downloads or
   * transcribes nothing for a message that starts no run. `deliver` decides again with the files.
   */
  const open = (raw: ExternalDelivery, authority: ExternalAuthority, outer?: WriteTx) =>
    decide(raw, authority, outer, (tx, input, agent, owner): OpenResult => {
      const checked = check(tx, input, agent, owner);
      if (checked.status !== 'accepted') return checked;
      checked.create();
      return { status: 'open', agentId: agent.id, conversationId: checked.conversationId };
    });

  return {
    deliver: (raw: ExternalDelivery, authority: ExternalAuthority, outer?: WriteTx) =>
      decide(raw, authority, outer, accept),
    open,
    close: (tx: WriteTx, match: Parameters<typeof closeThreads>[2]) => closeThreads(ctx, tx, match),
    triggerPayload: group.triggerPayload,
    finish: group.finish,
    start: group.start,
    stop: group.stop,
    disconnect(accountId: string, tx?: WriteTx) {
      ctx.inTx(tx, (inner) => group.disconnect(inner, accountId));
    },
  };
}
