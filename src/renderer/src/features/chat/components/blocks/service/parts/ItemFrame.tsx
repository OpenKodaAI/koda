import type { ReactNode } from 'react';
import type { ServiceItem } from '@/domain';
import { cn } from '@/shared/lib/cn';
import { primaryOf } from '../actions/action-meta';
import { DetailButtons, RowButton } from '../actions/ItemButtons';
import { ItemMenu } from '../actions/ItemMenu';
import { ItemNotes } from '../actions/ItemNotes';
import { ItemQuestion } from '../actions/ItemQuestion';
import { useFocusBack } from '../actions/use-focus-back';
import { useItemActions } from '../actions/use-item-actions';

export interface ItemFrameProps {
  item: ServiceItem;
  detail: boolean;
  /** An avatar, a picture, a date or an icon. */
  lead?: ReactNode;
  /** At the end of the first line: a time, an amount. */
  aside?: ReactNode;
  /** Across the whole card, above the rest: the preview of a single item. */
  cover?: ReactNode;
  /** Across the whole card, under the words of a single item: a table. */
  body?: ReactNode;
  children: ReactNode;
}

/** An item of a card: one row among others, or the whole card when it is alone. */
export function ItemFrame({ detail, ...props }: ItemFrameProps) {
  return detail ? <Detail {...props} /> : <Row {...props} />;
}

/** The lines of an item. Only the first one shares its width with what stands at its end. */
const lines =
  'grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] gap-x-2 gap-y-0.5 [&>*]:col-span-2 [&>*]:min-w-0 [&>*:first-child]:col-span-1';
const end = '!col-span-1 !col-start-2 row-start-1 -my-1 flex h-7 items-center gap-1 self-start';

type FrameProps = Omit<ItemFrameProps, 'detail'>;

function Row({ item, lead, aside, children }: FrameProps) {
  const actions = useItemActions(item);
  const { menu, notes } = useFocusBack(item, actions);
  const { title } = item;
  const button = actions.joinUrl !== undefined || primaryOf(actions.direct) !== undefined;
  return (
    <div className="group/item flex min-w-0 flex-col gap-1 rounded-xl px-2.5 py-2 transition-colors duration-(--duration-fast) hover:bg-hover">
      <div className="flex min-w-0 items-start gap-3">
        {lead}
        <div className={lines}>
          {children}
          <ItemNotes ref={notes} item={item} actions={actions} />
          <div className={end}>
            {/* One place for two things: what the item says, and under the pointer what it does. */}
            <div className="grid items-center justify-items-end [&>*]:col-start-1 [&>*]:row-start-1">
              <div
                className={cn(
                  'empty:hidden',
                  button &&
                    'md:group-focus-within/item:opacity-0 md:group-hover/item:opacity-0 touch:!opacity-100',
                )}
              >
                {aside}
              </div>
              {button ? (
                <div className="opacity-0 group-focus-within/item:opacity-100 group-hover/item:opacity-100 max-md:hidden touch:hidden">
                  <RowButton title={title} actions={actions} />
                </div>
              ) : null}
            </div>
            <ItemMenu triggerRef={menu} title={title} actions={actions} />
          </div>
        </div>
      </div>
      <ItemQuestion title={title} actions={actions} />
    </div>
  );
}

function Detail({ item, lead, aside, cover, body, children }: FrameProps) {
  const actions = useItemActions(item);
  const { menu, notes } = useFocusBack(item, actions);
  const { title } = item;
  return (
    <div className="flex min-w-0 flex-col">
      {cover ? <div className="pt-2">{cover}</div> : null}
      <div className="flex min-w-0 items-start gap-3 px-4 pt-3">
        {lead}
        <div className={cn(lines, 'gap-y-1')}>
          {children}
          {aside ? <div className={end}>{aside}</div> : null}
        </div>
      </div>
      {body}
      <div className="flex min-w-0 flex-col gap-3 px-4 pt-3 pb-4">
        <ItemNotes ref={notes} item={item} actions={actions} />
        <ItemQuestion title={title} actions={actions} />
        <div
          className={cn(
            'flex flex-wrap items-center gap-1.5 empty:hidden',
            // A button without a surface starts where the words above it start.
            actions.joinUrl === undefined && primaryOf(actions.direct) === undefined && '-ms-3',
          )}
        >
          <DetailButtons title={title} actions={actions} />
          <ItemMenu triggerRef={menu} title={title} actions={actions} beside />
        </div>
      </div>
    </div>
  );
}

/** A picture with its words under it, in a grid of them. */
export function ItemTile({
  item,
  picture,
  children,
  className,
}: {
  item: ServiceItem;
  picture: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const actions = useItemActions(item);
  const { menu, notes } = useFocusBack(item, actions);
  const { title } = item;
  return (
    <div className={cn('flex min-w-0 flex-col gap-2', className)}>
      {picture}
      <div className={lines}>
        {children}
        <ItemNotes ref={notes} item={item} actions={actions} />
        <div className={end}>
          <ItemMenu triggerRef={menu} title={title} actions={actions} />
        </div>
      </div>
      <ItemQuestion title={title} actions={actions} />
    </div>
  );
}
