import { vi } from 'vitest';
import type { MessageBlockEntity } from '@koda/contracts/entities/message-blocks';
import type { PermissionMode } from '@koda/contracts/entities/common';
import { POLL, type SessionCore } from './m9-session-fixture';
import { agentOf } from './m9-tools-fixture';

/** Runs whose replies hold rows of work (L08 §9.1), in a composed Core. */

export type Work = Extract<MessageBlockEntity, { type: 'work' }>;
export interface Turn {
  stream: object[];
}

const usage = { input: 1, output: 1 };
export const call = (name: string, args: object = {}) => ({ toolCall: { name, args } });
export const text = (value: string) => ({ text: value });
/** One turn that calls one tool. */
export const tool = (name: string, args: object = {}): Turn => ({ stream: [call(name, args)] });
export const last: Turn = { stream: [text('Done.')] };

export const isWork = (block: MessageBlockEntity): block is Work => block.type === 'work';

/** Kinds and states of a reply in order: `[['read:done', 'edit:done'], 'text']`. */
export const outline = (blocks: readonly MessageBlockEntity[]) =>
  blocks.map((block) =>
    isWork(block) ? block.calls.map(({ kind, status }) => `${kind}:${status}`) : block.type,
  );

export async function worker(t: SessionCore, mode: PermissionMode = 'auto-edit') {
  const agent = await agentOf(t, mode);
  const { conversationId, connectionId } = agent;
  const replies = async () => {
    const { items } = await t.client.messages.list({ conversationId, limit: 50 });
    return items.filter(({ author }) => author.kind === 'agent');
  };
  return {
    ...agent,
    outputDir: agent.agent.storage.outputDir,
    replies,
    /** Every block of every reply. */
    blocks: async () => (await replies()).flatMap(({ blocks }) => blocks),
    /** Without turns the rest of the script goes on. */
    async start(
      turns: readonly Turn[] | undefined,
      message = 'go on',
      uploadIds: `upl_${string}`[] = [],
    ) {
      if (turns)
        await t.client.test.fakeModel.load({
          connectionId,
          script: { turns: turns.map((turn) => ({ ...turn, usage })) },
        });
      const { value } = await t.client.sessions.send({
        conversationId,
        text: message,
        uploadIds,
        delivery: 'queue',
      });
      return value.runId;
    },
    waits: (runId: string) =>
      t.drive(
        vi.waitFor(() => {
          const status = t.status(runId)?.status;
          if (status !== 'waiting_approval') throw new Error(status);
        }, POLL),
      ),
    requests: async () => (await t.client.test.fakeModel.calls({ connectionId })).calls,
  };
}

/** The stored log of a conversation. */
export const log = (t: SessionCore, conversationId: string) =>
  t.core.db.conn
    .prepare<[string], { type: string; payload: string; message_id: string | null }>(
      `SELECT e.type, e.payload, e.message_id FROM session_events e
         JOIN sessions s ON s.id = e.session_id WHERE s.conversation_id = ? ORDER BY e.seq`,
    )
    .all(conversationId);
