import type { Message, MessageBlock } from '@/domain';
import type { ApprovalCardView, OutputOf } from '@/services';

export type PendingBlock = Extract<MessageBlock, { type: 'decision' } | { type: 'form' }>;

/** An approval the card shows, with where it came from. */
export type PendingApproval = ApprovalCardView & {
  source?: Pick<OutputOf<'approvals.get'>, 'conversationId' | 'sessionId'>;
  messageId: string | null;
  /** The screens' id of the asking agent (a fixture slug on the web). */
  agentId: string | null;
};

export interface PendingRequest {
  /** Stable key: the approval id, or message id + block index. */
  key: string;
  /** The message that holds the request (absent for an approval no block shows yet). */
  messageId?: string;
  blockIndex?: number;
  agentId?: string;
  block: PendingBlock;
  /** Set when the request is an approval: its expiry and the options it offers. */
  approval?: PendingApproval;
}

/** A request that ended without an answer: its time ended, or it was cancelled (L06 §5.11.1). */
export function closedRequest(block: MessageBlock) {
  if (block.type !== 'decision' && block.type !== 'form') return;
  if (!block.closedReason) return;
  return { id: block.id, title: block.title, reason: block.closedReason };
}

export function isPending(block: MessageBlock): block is PendingBlock {
  if (closedRequest(block)) return false;
  if (block.type === 'decision') return block.resolvedOptionId === undefined;
  if (block.type === 'form') return !block.submitted;
  return false;
}

/**
 * Unanswered decisions and unsubmitted forms, oldest first. The message whose text is streaming
 * right now (`streamingId`) is skipped: its blocks are not final.
 */
export function pendingRequests(messages: Message[], streamingId?: string): PendingRequest[] {
  const result: PendingRequest[] = [];
  for (const message of messages) {
    if (message.id === streamingId || message.branch === 'rewound') continue;
    message.blocks.forEach((block, blockIndex) => {
      if (!isPending(block)) return;
      result.push({
        key: `${message.id}:${blockIndex}`,
        messageId: message.id,
        blockIndex,
        agentId: message.author.kind === 'agent' ? message.author.agentId : undefined,
        block,
      });
    });
  }
  return result;
}

/**
 * Joins the requests the transcript shows with the Core's pending approvals (L09 §5.8). A block
 * whose id is an approval is shown as that approval. Keep Undo reachable for a held answer until
 * closure is confirmed. An approval without a block yet becomes a request of its own, built by
 * `toBlock`. `approvals` is undefined while unread: every block then stays.
 */
export function withApprovals(
  requests: PendingRequest[],
  approvals: PendingApproval[] | undefined,
  toBlock: (approval: PendingApproval) => PendingBlock,
  awaitingConfirmation?: (id: string) => boolean,
): PendingRequest[] {
  if (!approvals) return requests;
  const byId = new Map(approvals.map((approval) => [approval.id as string, approval]));
  const shown = new Set<string>();
  const result: PendingRequest[] = [];
  for (const request of requests) {
    const id = request.block.id;
    if (!id.startsWith('apr_')) {
      result.push(request);
      continue;
    }
    const approval = byId.get(id);
    if (!approval) {
      if (awaitingConfirmation?.(id)) result.push(request);
      continue;
    }
    shown.add(id);
    result.push({ ...request, approval, block: offeredBlock(toBlock(approval), approval) });
  }
  for (const approval of approvals) {
    if (shown.has(approval.id)) continue;
    result.push({
      key: approval.id,
      ...(approval.messageId ? { messageId: approval.messageId } : {}),
      ...(approval.agentId ? { agentId: approval.agentId } : {}),
      block: toBlock(approval),
      approval,
    });
  }
  return result;
}

// A transcript can predate the current policy. Never offer a persistent grant for spend
// or tainted egress just because a previous block included that option.
function offeredBlock(built: PendingBlock, approval: PendingApproval): PendingBlock {
  return built.type === 'decision' && !approval.alwaysOffered
    ? { ...built, options: built.options.filter((option) => option.id !== 'always-allow') }
    : built;
}
