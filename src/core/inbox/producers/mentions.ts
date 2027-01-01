import type { NewInboxItem } from '../item-input';
import { chatHref, taskHref } from './keys';
import type { InboxSources, NamedIn } from './ports';

type Item = Omit<NewInboxItem, 'eventSeq' | 'at'>;
type Sources = Pick<InboxSources, 'agentName' | 'conversationTitle' | 'viewing'>;

/** An agent that called the person in a conversation (L25 §5.2). Nobody is told what they look at. */
export function mentionItem(sources: Sources, said: NamedIn, runId?: string): Item | undefined {
  const { agentId, conversationId, messageId, text } = said;
  if (sources.viewing?.(chatHref(conversationId))) return undefined;
  return {
    kind: 'mention',
    titleKey: 'inbox.mention',
    titleParams: {
      agent: sources.agentName(agentId) ?? '',
      place: sources.conversationTitle(conversationId) ?? '',
    },
    ...(text ? { bodyText: text } : {}),
    coalesceKey: `mention:${conversationId}`,
    href: chatHref(conversationId, messageId),
    ...{ agentId, conversationId, messageId },
    ...(runId === undefined ? {} : { runId }),
  };
}

/** The same in a comment on a task. */
export function commentItem(
  sources: Sources & Pick<InboxSources, 'task'>,
  taskId: string,
  { agentId, text }: Pick<NamedIn, 'agentId' | 'text'>,
): Item | undefined {
  const task = sources.task(taskId);
  if (!task || sources.viewing?.(taskHref(taskId))) return undefined;
  return {
    kind: 'mention',
    titleKey: 'inbox.task_mention',
    titleParams: { agent: sources.agentName(agentId) ?? '', key: task.key },
    ...(text ? { bodyText: text } : {}),
    coalesceKey: `mention:${taskId}`,
    href: taskHref(taskId),
    ...{ agentId, taskId },
  };
}
