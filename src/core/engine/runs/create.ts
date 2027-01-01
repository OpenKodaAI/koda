import type { WriteTx } from '../../db';
import type { Principal } from '@koda/contracts/principal';
import { createCheckpointStore } from '../checkpoints/store';
import { writtenBy } from '../messages/authored';
import { createGivenRuns } from '../given';
import { messageSearchSource } from '../messages/search-source';
import { closeMirrors } from '../mirror/open';
import type { EngineRunsDeps } from './context';
import { createEngineCore } from './module';
import { createSessionsService } from './service';

/**
 * Builds the M3 half of the engine (package S): the core (log, projector, run state machine,
 * scheduler, writer, commands), its RPC service and the ports other modules consume.
 * `readConversation` is the conversations service's contract read (`conversations.get`'s row).
 */
export function createEngineRuns(deps: EngineRunsDeps & { readConversation(id: string): unknown }) {
  const core = createEngineCore(deps);
  return {
    service: createSessionsService(core, deps.readConversation),
    external: core.external,
    /** L06 §5.3 rule 9: tasks, automations, channels and workers create runs here. */
    work: core.work,
    /**
     * Stops a run and what it started inside the caller's transaction, so the row that no longer
     * wants the run commits with its end. The driver is told after the commit.
     */
    stopIn(tx: WriteTx, runId: string, principal: Principal): void {
      core.commands.stop({ runId }, principal, tx);
    },
    /** L19: members, requests and workers. */
    channels: core.channels,
    /** L24b §5.15, §5.24: on a host, what its desktop asks for. */
    given: createGivenRuns(core.ctx, core.transitions, core.commands),
    /** L06 §5.10: a finished run's result, written into another conversation. */
    deliveries: core.deliveries,
    log: core.log,
    /** Sessions whose log is a host's (§5.17). */
    mirrors: core.mirrors,
    transitions: core.transitions,
    store: core.store,
    scheduler: core.scheduler,
    writer: core.writer,
    sessionEvents: core.toolEvents,
    liveFacts: core.liveFacts,
    runControl: core.runControl,
    registry: core.registry,
    checkpoints: createCheckpointStore(core.ctx),
    /** L06 §5.19 message documents (registered once L25 has a `message` kind). */
    messageSearch: messageSearchSource(core.ctx.db),
    /** When an agent wrote its messages since then, for its overview (L10 §5.6.3). */
    writtenBy: (agentId: string, since: number) => writtenBy(core.ctx.db, agentId, since),
    attachDriver: core.attachDriver,
    attachHolds: core.attachHolds,
    /** The engine context the run driver (N, `engine/runner`) works in. */
    ctx: core.ctx,
    /** For `ConversationsModule.attachRuns`. */
    conversationRuns: {
      maintaining: (id: string) => core.ctx.maintenance.has(id),
      purge(tx: WriteTx, conversationId: string) {
        core.ctx.compactions?.purge(tx, conversationId);
        core.ctx.cli?.purge(tx, conversationId);
        closeMirrors(core.ctx, tx, conversationId);
        const attachments = core.ctx.attachments;
        if (attachments?.release) {
          const messages = tx.conn
            .prepare('select id from messages where conversation_id=?')
            .pluck()
            .all(conversationId) as string[];
          for (const id of messages) attachments.release(tx, id);
        }
      },
      nonTerminal: (conversationId: string) => core.store.nonTerminal(conversationId),
      stopAll(conversationId: string, principal: Principal) {
        for (const run of core.store.nonTerminal(conversationId)) {
          core.commands.stop({ runId: run.id }, principal);
        }
      },
    },
  };
}

export type EngineRuns = ReturnType<typeof createEngineRuns>;
