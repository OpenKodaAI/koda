import { AgentAvatar, type AvatarAgent } from '@/design-system/mascots';
import { AlarmClock, Mail, MailOpen } from 'lucide-react';
import { SwipeRow, Timestamp } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { useTranslation } from 'react-i18next';
import type { InboxEntry } from '../lib/inbox-view';
import { ItemCount } from './ItemCount';
import { KindGlyph } from './KindGlyph';
import { RowActions } from './RowActions';

export interface InboxRowProps {
  item: InboxEntry;
  agent?: AvatarAgent;
  selected: boolean;
  onSelect: () => void;
  onToggleRead: () => void;
  onSnooze: () => void;
  onOpen: () => void;
}

/**
 * 60px row: the agent's avatar (or the kind glyph when no agent is involved), title (bold when
 * unread, two lines when there is no body), the kind icon and one line of body, time; actions on
 * hover, and on a phone by pulling the row aside.
 */
export function InboxRow({
  item,
  agent,
  selected,
  onSelect,
  onToggleRead,
  onSnooze,
  onOpen,
}: InboxRowProps) {
  const { t } = useTranslation('inbox');
  const kind = t(`kinds.${item.kind}`);
  return (
    <li className="group relative" data-inbox-id={item.id}>
      {/* A finger pulls the row: to the right it is read, to the left it comes back later. */}
      <SwipeRow
        right={
          item.waiting
            ? undefined
            : {
                icon: item.read ? <Mail strokeWidth={1.75} /> : <MailOpen strokeWidth={1.75} />,
                onAct: onToggleRead,
              }
        }
        left={{ icon: <AlarmClock strokeWidth={1.75} />, onAct: onSnooze }}
      >
        <button
          type="button"
          data-inbox-row
          onClick={onSelect}
          onDoubleClick={onOpen}
          aria-current={selected || undefined}
          className={cn(
            'relative flex h-15 w-full items-center gap-3 rounded-2xl pr-3 pl-4 text-left transition-colors duration-100 outline-none focus-visible:ring-2 focus-visible:ring-line-strong touch:h-17',
            selected ? 'bg-selected' : 'hover:bg-hover',
          )}
        >
          <span
            aria-hidden
            className={cn(
              'absolute left-1.5 size-1.5 rounded-full bg-fg transition-opacity',
              item.read ? 'opacity-0' : 'opacity-100',
            )}
          />
          {agent ? (
            <AgentAvatar
              agent={agent}
              size="md"
              animated={false}
              ringClassName={selected ? 'ring-transparent' : 'ring-canvas'}
            />
          ) : (
            <KindGlyph kind={item.kind} className="size-8.5 rounded-full" />
          )}
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="flex min-w-0 items-center gap-1.5">
              <span
                className={cn(
                  'text-sm',
                  // Nothing under it: the title takes both lines instead of being cut.
                  item.body ? 'truncate' : 'line-clamp-2 leading-snug',
                  item.read ? 'text-fg-secondary' : 'font-semibold text-fg',
                )}
              >
                {item.title}
              </span>
              <ItemCount count={item.count} />
            </span>
            {item.body ? (
              <span className="flex min-w-0 items-center gap-1.5 text-xs text-fg-muted">
                <KindGlyph kind={item.kind} size="sm" label={kind} />
                <span className="truncate">{item.body}</span>
              </span>
            ) : (
              <span className="sr-only">{kind}</span>
            )}
          </span>
          <Timestamp
            date={item.at}
            className={cn(
              'shrink-0 text-xs leading-5 text-fg-muted group-focus-within:invisible group-hover:invisible touch:visible!',
              item.body && 'mt-2.75 h-5 self-start',
            )}
          />
        </button>
      </SwipeRow>
      <RowActions
        item={item}
        onToggleRead={onToggleRead}
        onSnooze={onSnooze}
        onOpen={onOpen}
        className={cn(
          'absolute top-1.5 right-1.5 hidden rounded-md p-0.5 shadow-sm group-focus-within:flex group-hover:flex touch:hidden!',
          selected ? 'bg-raised' : 'bg-overlay',
        )}
      />
    </li>
  );
}
