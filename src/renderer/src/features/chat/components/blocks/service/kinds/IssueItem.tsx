import { CircleCheck, CircleDot, CircleX } from 'lucide-react';
import { Avatar, Tag } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { useNow } from '@/shared/live';
import { useDates } from '@/shared/preferences';
import { PriorityGlyph } from '../../entities/PriorityGlyph';
import { useBlocksT } from '../../use-blocks-t';
import { dueDay, namesOf, priorityOf, textOf } from '../item-facts';
import { Fact, Facts } from '../parts/Facts';
import { ItemFrame } from '../parts/ItemFrame';
import { ItemState } from '../parts/ItemState';
import { ItemText } from '../parts/ItemText';
import { ItemTitle } from '../parts/ItemTitle';
import type { ServiceItemProps } from '../service-card';

const glyphs = {
  neutral: [CircleDot, 'text-fg-muted'],
  success: [CircleCheck, 'text-success'],
  warning: [CircleDot, 'text-warning'],
  danger: [CircleX, 'text-danger'],
  info: [CircleDot, 'text-info'],
  ai: [CircleCheck, 'text-ai'],
} as const;

const LABELS = 3;

/** A ticket, a task or a card of a board: its state, its number, how urgent it is and who has it. */
export function IssueItem({ item, detail }: ServiceItemProps) {
  const { t } = useBlocksT();
  const dates = useDates();
  const now = useNow(60_000);
  const { key, state, priority, labels = [], dueAt, place } = item;
  const [assignee] = namesOf(item, 'assignee', 'owner');
  const [Glyph, color] = glyphs[state?.tone ?? 'neutral'];
  const level = priority ? priorityOf(priority) : undefined;
  const text = textOf(item);

  return (
    <ItemFrame
      item={item}
      detail={detail}
      lead={
        <Glyph
          strokeWidth={1.75}
          aria-hidden
          className={cn('shrink-0', detail ? 'mt-0.75 size-4.5' : 'mt-0.5 size-4', color)}
        />
      }
    >
      <div className={cn('flex min-w-0 gap-2', detail ? 'flex-col gap-0.5' : 'items-baseline')}>
        {key ? <span className="shrink-0 font-mono text-xs text-fg-muted">{key}</span> : null}
        <ItemTitle item={item} detail={detail} />
      </div>
      {detail && text ? <ItemText text={text} detail /> : null}
      <Facts>
        {state ? <ItemState state={state} /> : null}
        {priority ? (
          <Fact icon={level ? <PriorityGlyph priority={level} /> : undefined}>{priority}</Fact>
        ) : null}
        {assignee ? (
          <Fact icon={<Avatar name={assignee} size="xs" aria-hidden />}>{assignee}</Fact>
        ) : null}
        {dueAt ? <span>{t('service.due', { day: dueDay(dueAt, dates, now) })}</span> : null}
        {place ? <Fact>{place}</Fact> : null}
        {!detail && labels.length > 0 ? <Fact>{labels.slice(0, LABELS).join(', ')}</Fact> : null}
      </Facts>
      {detail && labels.length > 0 ? (
        <div className="flex flex-wrap gap-1.5 pt-1">
          {labels.map((label) => (
            <Tag key={label} variant="chip">
              {label}
            </Tag>
          ))}
        </div>
      ) : null}
    </ItemFrame>
  );
}
