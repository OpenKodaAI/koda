import type { Message } from '@/domain';
import { createDates, type Dates } from '@/shared/lib/dates';

/** Consecutive messages from the same author within this window share one header. */
export const GROUP_WINDOW_MS = 5 * 60_000;

export type DayKind = 'today' | 'yesterday' | 'earlier';

export interface DaySeparatorItem {
  kind: 'day';
  key: string;
  day: DayKind;
  /** First message of the day, for labels like "Yesterday 11:12 PM". */
  at: string;
}

export interface MessageGroupItem {
  kind: 'group';
  key: string;
  author: Message['author'];
  messages: Message[];
}

interface RewoundItem {
  kind: 'rewound';
  key: string;
  messages: Message[];
}

export type TranscriptItem = DaySeparatorItem | MessageGroupItem | RewoundItem;

function authorKey(author: Message['author']): string {
  return author.kind === 'agent' ? `agent:${author.agentId}` : author.kind;
}

/** The day before `day`, both `YYYY-MM-DD`. */
const dayBefore = (day: string) =>
  new Date(Date.parse(day) - 86_400_000).toISOString().slice(0, 10);

export function dayKind(
  iso: string,
  now: Date = new Date(),
  dates: Pick<Dates, 'dayKey'> = createDates({ locale: 'en' }),
): DayKind {
  const day = dates.dayKey(iso);
  const today = dates.dayKey(now) ?? '';
  if (day === today) return 'today';
  return day === dayBefore(today) ? 'yesterday' : 'earlier';
}

/** Whether what the agent writes now goes under the header of `message`. */
export function joinsMessage(message: Message, agentId: string, now: number): boolean {
  return (
    authorKey(message.author) === authorKey({ kind: 'agent', agentId }) &&
    now - new Date(message.createdAt).getTime() <= GROUP_WINDOW_MS
  );
}

function joinsGroup(group: MessageGroupItem, message: Message, created: Date): boolean {
  const previous = group.messages.at(-1);
  return (
    previous !== undefined &&
    authorKey(group.author) === authorKey(message.author) &&
    created.getTime() - new Date(previous.createdAt).getTime() <= GROUP_WINDOW_MS &&
    !message.replyToId
  );
}

/**
 * Splits a transcript into day separators and author groups. A new group starts when the
 * author changes, more than five minutes pass, the day changes, or a message is a reply.
 */
export function groupMessages(
  messages: Message[],
  now: Date = new Date(),
  foldRewound = true,
  dates: Pick<Dates, 'dayKey'> = createDates({ locale: 'en' }),
): TranscriptItem[] {
  const items: TranscriptItem[] = [];
  let lastDay: string | undefined;
  let group: MessageGroupItem | undefined;

  for (const message of messages) {
    if (foldRewound && message.branch === 'rewound') {
      const previous = items.at(-1);
      if (previous?.kind === 'rewound') previous.messages.push(message);
      else items.push({ kind: 'rewound', key: `rewound-${message.id}`, messages: [message] });
      group = undefined;
      continue;
    }
    const created = new Date(message.createdAt);
    const day = dates.dayKey(message.createdAt);
    if (day !== lastDay) {
      items.push({
        kind: 'day',
        key: `day-${day}`,
        day: dayKind(message.createdAt, now, dates),
        at: message.createdAt,
      });
      lastDay = day;
      group = undefined;
    }
    if (group && joinsGroup(group, message, created)) {
      group.messages.push(message);
    } else {
      group = {
        kind: 'group',
        key: `group-${message.id}`,
        author: message.author,
        messages: [message],
      };
      items.push(group);
    }
  }
  return items;
}
