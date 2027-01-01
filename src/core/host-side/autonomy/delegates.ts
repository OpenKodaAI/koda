import type { Id } from '@koda/contracts/ids';
import type { RunBundleV1, RunTemplateV1 } from '@koda/contracts/link/run-bundle';
import type { Principal } from '@koda/contracts/principal';
import type { InstructionSource } from '@koda/contracts/entities/session';
import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import type { Carried } from './carried';
import type { AutonomyDeps, InstalledWorker } from './ports';
import type { Templates } from './templates';

/**
 * The agents that a run of an automation may give work to while nobody can be asked (L24b §5.32).
 * They came with the install of that automation, because the person named them in its words.
 */

const RUN = `select r.id, r.trigger, r.initiating_principal as principal, r.unattended,
    r.instruction_source as instructionSource, r.input_message_id as messageId, m.blocks,
    r.parent_run_id as parentRunId, r.root_run_id as rootRunId, r.start_key as startKey, r.depth,
    r.chain_depth as chainDepth, r.conversation_id as conversationId
  from runs r join messages m on m.id = r.input_message_id where r.id = ?`;
interface Row {
  id: Id<'run'>;
  trigger: RunBundleV1['run']['trigger'];
  principal: Principal;
  unattended: number;
  instructionSource: InstructionSource;
  messageId: Id<'msg'>;
  blocks: string;
  parentRunId: Id<'run'>;
  rootRunId: Id<'run'>;
  startKey: string;
  depth: number;
  chainDepth: number;
  conversationId: string;
}
const KEY = 'delegate:';

export function createDelegates(
  deps: Pick<AutonomyDeps, 'ids'>,
  parts: { templates: Templates; carried: Carried; lend(runId: string): void },
) {
  const { templates, carried, lend } = parts;

  async function templateOf(callerRunId: string, agentId: string) {
    const content = await carried(callerRunId);
    return content?.delegateTemplates.find((one) => one.agentId === agentId)?.template;
  }

  function runOf(tx: WriteTx, runId: string): { run: RunBundleV1['run']; conversationId: string } {
    const row = tx.conn.prepare(RUN).get(runId) as Row;
    const { id, trigger, principal, instructionSource, messageId, blocks } = row;
    const { parentRunId, rootRunId, depth, chainDepth, conversationId } = row;
    return {
      conversationId,
      run: {
        ...{ id, trigger, principal, instructionSource, unattended: row.unattended === 1 },
        input: {
          ...{ messageId, author: 'system', attachments: [] },
          blocks: JSON.parse(blocks) as RunBundleV1['run']['input']['blocks'],
        },
        worker: {
          ...{ parentRunId, rootRunId, depth, chainDepth },
          callId: row.startKey.slice(KEY.length) as Id<'stp'>,
        },
      },
    };
  }

  const place = (
    template: RunTemplateV1,
    conversationId: Id<'cnv'>,
    { chain, write }: { chain: RunTemplateV1['models']; write(tx: WriteTx): void },
  ): InstalledWorker => ({
    conversationId,
    open: write,
    began(tx, runId) {
      const { run } = runOf(tx, runId);
      const bundle = templates.bundleOf(template, conversationId, run);
      if (!bundle) throw new KodaError('agent.not_found', { params: { id: template.agent.id } });
      templates.keep(tx, runId, bundle, chain);
      tx.afterCommit(() => lend(runId));
    },
  });

  return {
    /** Whether this host may decide about that agent by itself. */
    has: async (callerRunId: string, agentId: string) =>
      (await templateOf(callerRunId, agentId)) !== undefined,
    /** Undefined for an agent that did not come with the install of this run. */
    async place(callerRunId: string, agentId: string): Promise<InstalledWorker | undefined> {
      const template = await templateOf(callerRunId, agentId);
      if (!template) return undefined;
      const conversationId = deps.ids.next('cnv');
      const prepared = await templates.prepare(template, conversationId);
      if (!prepared) throw new KodaError('host.provider_unreachable');
      return place(template, conversationId, prepared);
    },
  };
}
export type Delegates = ReturnType<typeof createDelegates>;
