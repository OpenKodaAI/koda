import { useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { Message } from '@/domain';
import { useHostName } from '@/features/hosts';
import { legacyEntityId, readQuery, toApprovalCard, useQuery } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';
import { rememberApprovals } from '@/shared/lib/approval-facts';
import {
  answerEntry,
  dropHeldAnswer,
  forgetSentAnswer,
  useAnswerEntries,
} from '@/shared/lib/deferred-answers';
import {
  approvalBlock,
  pendingRequests,
  useChatStore,
  withApprovals,
  type PendingApproval,
  type PendingBlock,
  type PendingRequest,
} from '../model';
import { useChat } from '../chat-context';

const EMPTY: Message[] = [];

/**
 * What waits for the person in this conversation (L06 §5.11.1, L09 §5.8): the decisions and forms
 * of the transcript joined with the Core's pending approvals of the conversation's session. An
 * approval the transcript does not show yet is built into a decision here, so a request is never
 * hidden because its block is late.
 */
export function usePendingRequests(): PendingRequest[] {
  const { t } = useTranslation('chat');
  const hostName = useHostName();
  const { conversation } = useChat();
  const id = conversation.id;
  const messages = useChatStore((state) => state.chats[id]?.messages ?? EMPTY);
  const streamingId = useChatStore((state) => state.chats[id]?.streamingId);
  const sessionId = useChatStore((state) => state.chats[id]?.transcript.cursor?.sessionId);
  // Only once the conversation's session is known: before, the query would list every pending
  // approval of every conversation, and a held answer would be dropped when the filter narrows.
  const approvals = useQuery(
    'approvals.list',
    { state: 'pending', ...(sessionId ? { sessionId } : {}) },
    { enabled: sessionId !== undefined },
  );
  // A peer can run without confinement even when native commands on this target are isolated.
  const guardrails = useQuery('guardrails.state', {});
  const unsandboxed = guardrails.data?.sandbox.some(
    (row) =>
      row.target === 'local' && (row.status === 'unsandboxed' || row.status === 'unavailable'),
  );

  // What answers made elsewhere need to know: when each approval expires, which options it offers.
  useEffect(() => {
    if (approvals.data) rememberApprovals(approvals.data.items);
  }, [approvals.data]);

  // A page can predate the streamed block, list a different session or stop before this id.
  // Only the request itself can prove it closed. Never cancel a newer choice with an old read.
  const held = useAnswerEntries();
  useEffect(() => {
    if (!approvals.data || approvals.refetching) return;
    let current = true;
    const open = new Set<string>(approvals.data.items.map((approval) => approval.id));
    for (const [key, entry] of Object.entries(held)) {
      if (!key.startsWith('apr_') || open.has(key) || entry.phase === 'sending') continue;
      void readQuery('approvals.get', { approvalId: key as `apr_${string}` }).then(
        (row) => {
          if (!current || row.id !== key || answerEntry(key) !== entry) return;
          if (row.state === 'pending') rememberApprovals([row]);
          else if (entry.phase === 'held') dropHeldAnswer(key);
          else forgetSentAnswer(key);
        },
        () => undefined, // The eventual send still gets an authoritative answer.
      );
    }
    return () => {
      current = false;
    };
  }, [approvals.data, approvals.refetching, held]);

  return useMemo(() => {
    const cards = approvals.data?.items.map((approval): PendingApproval => {
      const card = toApprovalCard(approval, translateMessage);
      const noSandbox =
        (unsandboxed || approval.details.noSandbox) && approval.classes.includes('execute');
      return {
        ...card,
        source: { conversationId: approval.conversationId, sessionId: approval.sessionId },
        details: noSandbox
          ? [
              ...card.details,
              {
                label: t('pending.noSandbox'),
                value: translateMessage({ key: 'guardrails.unsandboxed.ack' }),
              },
            ]
          : card.details,
        messageId: approval.messageId,
        agentId: approval.agentId ? legacyEntityId(approval.agentId) : null,
      };
    });
    const toBlock = (card: PendingApproval): PendingBlock =>
      approvalBlock(card, (key, params) => t(key, params ?? {}), hostName);
    return withApprovals(
      pendingRequests(messages, streamingId),
      cards,
      toBlock,
      (key) => held[key]?.phase === 'held',
    );
  }, [approvals.data, messages, streamingId, t, unsandboxed, held, hostName]);
}
