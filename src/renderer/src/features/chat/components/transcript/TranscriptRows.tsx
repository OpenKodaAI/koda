import { useMemo, useRef, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { useDates } from '@/shared/preferences';
import type { Message } from '@/domain';
import { clockNow } from '@/shared/live';
import { groupMessages, slots, type TranscriptItem } from '../model';
import { DaySeparator } from './DaySeparator';
import { HistoryFold } from './HistoryFold';
import { MessageGroup } from './MessageGroup';
import { useRowWindow } from './use-row-window';

interface TranscriptRowsProps {
  messages: Message[];
  streamingId?: string;
  hasEarlier?: boolean;
  expanded?: boolean;
}

function useItems(messages: Message[], expanded?: boolean): TranscriptItem[] {
  const dates = useDates();
  return useMemo(
    () => groupMessages(messages, new Date(clockNow()), !expanded, dates),
    [messages, expanded, dates],
  );
}

interface RowProps {
  item: TranscriptItem;
  streamingId?: string;
  /** The conversation has older messages than the first row shows. */
  partial?: boolean;
}

function Row({ item, streamingId, partial }: RowProps) {
  const { t } = useTranslation('chat');
  if (item.kind === 'day') return <DaySeparator item={item} />;
  if (item.kind === 'group') return <MessageGroup item={item} streamingId={streamingId} />;
  return (
    <HistoryFold
      label={t(partial ? 'transcript.rewoundPartial' : 'transcript.rewound', {
        count: item.messages.length,
      })}
      messageIds={item.messages.map((message) => message.id).join(' ')}
    >
      <TranscriptRows messages={item.messages} expanded />
    </HistoryFold>
  );
}

export function TranscriptRows({
  messages,
  streamingId,
  hasEarlier,
  expanded,
}: TranscriptRowsProps) {
  const items = useItems(messages, expanded);
  return items.map((item, index) => (
    <Row key={item.key} item={item} streamingId={streamingId} partial={hasEarlier && index === 0} />
  ));
}

type LiveRowsProps = Omit<TranscriptRowsProps, 'expanded'> & {
  viewport: RefObject<HTMLElement | null>;
};

/** The rows of the open conversation, which can be ten thousand: only those near the view are drawn. */
export function LiveRows({ messages, streamingId, hasEarlier, viewport }: LiveRowsProps) {
  const items = useItems(messages);
  const list = useRef<HTMLDivElement>(null);
  const keys = useMemo(() => items.map((item) => item.key), [items]);
  const keyOf = (id: string) =>
    items.find((item) => item.kind !== 'day' && item.messages.some((message) => message.id === id))
      ?.key;
  const { far, row, touch } = useRowWindow(keys, keyOf, viewport, list);
  return (
    <div ref={list} className="flex flex-col gap-4 empty:hidden">
      {slots(items, far).map((slot) =>
        'spacer' in slot ? (
          // Its height is there in the same frame. The transition that reduced motion gives everything
          // would end one later, and the rows would come and go for ever.
          <div
            key={slot.spacer}
            aria-hidden
            className="transition-none"
            style={{ height: slot.height }}
          />
        ) : (
          <div
            key={slot.row.key}
            ref={row}
            data-row={slot.row.key}
            onClickCapture={() => touch(slot.row.key)}
          >
            <Row
              item={slot.row}
              streamingId={streamingId}
              partial={hasEarlier && slot.row === items[0]}
            />
          </div>
        ),
      )}
    </div>
  );
}
