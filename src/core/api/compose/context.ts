import { createContext, type ContextModule } from '../../context';
import type { SkillsModule } from '../../skills';
import type { Conversation } from '@koda/contracts/entities/conversation';
import type { RuntimeKind } from '@koda/contracts/entities/runtime';
import type { SkillProbe } from './m6-runtime-files-scope';
import type { Kernel } from './types';

/**
 * Step 7 of the M3 breakdown §2.5 (package X, L07): token accounting over the context tables and
 * the `chat.slashCommands` facade over the engine's conversations (late: the engine is built
 * after this step). Read command capabilities from the selected session at query time.
 *
 * Wired elsewhere, once their producers exist: the assembler (`context.assembler(ports)`) is built
 * by the runner at step 9 (`runner.ts`, `runner-context.ts`), and `context.estimator` reaches the
 * ledger as `compose.ts` builds usage right after this step (`buildUsage`, L21 §5.8).
 */
export function buildContext(
  k: Pick<Kernel, 'db' | 'clock'>,
  deps: {
    engine: {
      get(): {
        service: {
          get(id: string): Pick<Conversation, 'id' | 'leadAgentId' | 'origin'> | undefined;
        };
      };
    };
    skills: SkillsModule['commands'];
    profileOf(id: string): { runtime: RuntimeKind } | undefined;
    skillsSynced(input: SkillProbe): boolean;
    supportsCompact(runtime: string, sessionId?: string): boolean;
  },
): ContextModule {
  const current = k.db.conn.prepare<
    [string],
    { sessionId: string | null; hostId: string | null; modelId: string | null; external: number }
  >(`
   select s.id sessionId, nullif(s.host_id,'hst_local') hostId, coalesce(c.model_id,a.model_id) modelId,
     exists (select 1 from engine_external_deliveries d where d.conversation_id=c.id and d.instruction_source='external') as external
   from conversations c left join sessions s on s.id=c.active_session_id and s.status='active' and s.conversation_id=c.id
   left join agents a on a.id=c.lead_agent_id where c.id=? and c.deleted_at is null`);
  return createContext({
    supportsCompact: (runtime, sessionId) =>
      !!sessionId && deps.supportsCompact(runtime, sessionId),
    db: k.db,
    clock: k.clock,
    conversations: {
      get(conversationId) {
        const conversation = deps.engine.get().service.get(conversationId);
        if (!conversation) return;
        const lead = conversation.leadAgentId;
        const row = current.get(conversation.id);
        const sessionId = row?.sessionId,
          external = !!row?.external;
        const runtime =
          (row?.modelId ? deps.profileOf(row.modelId)?.runtime : undefined) ?? 'native';
        const skillsSynced =
          runtime === 'native' ||
          !!(
            lead &&
            sessionId &&
            deps.skillsSynced({ runtime, sessionId, agentId: lead, hostId: row.hostId, external })
          );
        return {
          id: conversation.id,
          runtime,
          skillsSynced,
          ...(sessionId ? { sessionId } : {}),
          skills:
            lead && skillsSynced && conversation.origin !== 'import'
              ? deps.skills(lead, { external })
              : [],
        };
      },
    },
  });
}
