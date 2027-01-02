import type { MessageParamsSchema } from '@koda/contracts/schemas/error';
import type * as z from 'zod';
import type { WriteTx } from '../../db';
import type { NewInboxItem } from '../item-input';
import { approvalKey, askKey, chatHref } from './keys';
import type { ApprovalSnapshot, InboxConsumerDeps } from './ports';

/** What a request asks can name something: a command, a file, a site (L25 §5.2.2). */
const NAMING: ReadonlySet<string> = new Set([
  ...['run', 'change', 'delete', 'read', 'open', 'send', 'fill', 'tool'],
  ...['egress', 'skill.write', 'instructions.write'],
]);

type Words = { key: string; params: z.output<typeof MessageParamsSchema> };

/** The words of a request. Without a name to give it says what kind of thing is asked (`_any`). */
export function askWords(
  { about, kind, title }: Pick<ApprovalSnapshot, 'about' | 'kind' | 'title'>,
  agent: string,
): Words {
  const asked = about ?? kind;
  if (!NAMING.has(asked)) return { key: `inbox.decision.${asked}`, params: { agent } };
  return title === ''
    ? { key: `inbox.decision.${asked}_any`, params: { agent } }
    : { key: `inbox.decision.${asked}`, params: { agent, title } };
}

/**
 * The requests of one agent in one conversation are one item (L25 §5.5), written from what waits
 * now and never from counting events: a single request can be answered in the inbox, several are
 * answered where they were asked, and with none left the item is over.
 */
export function createAsks({ sources, inbox }: Pick<InboxConsumerDeps, 'sources' | 'inbox'>) {
  function itemOf(
    waiting: readonly ApprovalSnapshot[],
    eventSeq: number,
  ): (NewInboxItem & { coalesceKey: string }) | undefined {
    const [first] = waiting;
    if (!first) return undefined;
    const count = waiting.length;
    const agent = (first.agentId && sources.agentName(first.agentId)) || '';
    const words = askWords(first, agent);
    const common = {
      kind: 'decision',
      coalesceKey: askKey(first),
      needsYouKey: approvalKey(first),
      count,
      href: chatHref(first.conversationId, first.messageId),
      eventSeq,
      at: Math.max(...waiting.map((approval) => approval.requestedAt)),
      ...(first.agentId ? { agentId: first.agentId } : {}),
      ...(first.conversationId ? { conversationId: first.conversationId } : {}),
    } as const;
    if (count > 1)
      return {
        ...common,
        titleKey: 'inbox.decision.many',
        titleParams: { agent, count },
        bodyKey: words.key,
        bodyParams: words.params,
      };
    return {
      ...common,
      titleKey: words.key,
      titleParams: words.params,
      ...(first.place ? { bodyKey: 'inbox.decision_in', bodyParams: { place: first.place } } : {}),
      approvalId: first.id,
      ...(first.messageId ? { messageId: first.messageId } : {}),
      ...(first.runId ? { runId: first.runId } : {}),
    };
  }

  return {
    /** A request came. It is news, also when it joins the others. */
    asked(approval: ApprovalSnapshot, eventSeq: number, tx: WriteTx): void {
      const item = itemOf(sources.pendingAsks(approval), eventSeq);
      if (item) inbox.add(item, tx);
    },

    /** A request is over, however it ended: the item says what is left, or leaves. */
    settled(approval: ApprovalSnapshot, resolution: string, eventSeq: number, tx: WriteTx): void {
      const item = itemOf(sources.pendingAsks(approval), eventSeq);
      if (item) inbox.restate(item, tx);
      else inbox.resolve({ coalesceKey: askKey(approval) }, resolution, tx);
    },

    /** At boot: one item for each group that waits, whatever an earlier Koda wrote or missed. */
    rebuild(tx: WriteTx): void {
      const done = new Set<string>();
      for (const approval of sources.openAsks()) {
        const key = askKey(approval);
        if (done.has(key)) continue;
        done.add(key);
        const item = itemOf(sources.pendingAsks(approval), 0);
        if (item && inbox.restate(item, tx) === undefined) inbox.add(item, tx);
      }
      for (const key of inbox.openKeys('ask:', tx))
        if (!done.has(key)) inbox.resolve({ coalesceKey: key }, 'closed', tx);
    },
  };
}
