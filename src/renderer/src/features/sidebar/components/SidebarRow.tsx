import { Ellipsis } from 'lucide-react';
import { useState, type DragEvent, type MouseEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ContextMenu, IconButton, Menu } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { useSidebarDrag } from '../lib/drag-store';
import { DropLine } from './DropLine';

export interface SidebarRowProps {
  /** Drag key (`conversation:id`…). Rows without one are not draggable. */
  dragKey?: string;
  active?: boolean;
  /** For rows that disclose nested rows. */
  'aria-expanded'?: boolean;
  /** Row height and left padding. */
  className?: string;
  onActivate: (event: MouseEvent<HTMLButtonElement>) => void;
  /** Items for the ⋯ menu and the context menu. */
  menu?: ReactNode;
  /** Meta shown at the end; hidden while hovering so the ⋯ button fits. */
  trailing?: ReactNode;
  /** Align the trailing meta with the first line (two-line rows) or center it. */
  trailingAlign?: 'center' | 'top';
  children: ReactNode;
  /** Nested rows rendered under this one, inside the same drop zone. */
  below?: ReactNode;
  lineBefore?: boolean;
  lineAfter?: boolean;
  onDragOver?: (event: DragEvent<HTMLElement>) => void;
  onDrop?: (event: DragEvent<HTMLElement>) => void;
}

/**
 * One sidebar row: selection, hover ⋯ menu, context menu, drag source and drop target.
 * The button is named by its visible content, so icons inside must carry their own labels.
 */
export function SidebarRow({
  dragKey,
  active,
  'aria-expanded': ariaExpanded,
  className,
  onActivate,
  menu,
  trailing,
  trailingAlign = 'center',
  children,
  below,
  lineBefore,
  lineAfter,
  onDragOver,
  onDrop,
}: SidebarRowProps) {
  const { t } = useTranslation('sidebar');
  const [menuOpen, setMenuOpen] = useState(false);
  const start = useSidebarDrag((state) => state.start);
  const end = useSidebarDrag((state) => state.end);
  const dragging = useSidebarDrag(
    (state) => state.source?.type === 'row' && state.source.key === dragKey,
  );

  const onDragStart = (event: DragEvent<HTMLDivElement>) => {
    if (!dragKey) return;
    event.stopPropagation();
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', dragKey);
    start({ type: 'row', key: dragKey });
  };

  const row = (
    <div
      draggable={Boolean(dragKey)}
      onDragStart={onDragStart}
      onDragEnd={end}
      className={cn(
        'group/row relative rounded-md transition-opacity duration-(--duration-fast)',
        dragging && 'opacity-40',
      )}
    >
      <button
        type="button"
        aria-current={active ? 'page' : undefined}
        aria-expanded={ariaExpanded}
        onClick={onActivate}
        onAuxClick={(event) => event.button === 1 && onActivate(event)}
        className={cn(
          'flex w-full min-w-0 items-center gap-2 rounded-md pr-2 pl-2 text-left text-sm text-fg-secondary outline-none',
          'transition-[background-color,color] duration-(--duration-fast) ease-out',
          'hover:bg-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-ring',
          active && 'bg-selected text-fg hover:bg-selected',
          menuOpen && 'bg-hover',
          className,
        )}
      >
        {children}
        {trailing ? (
          <span
            className={cn(
              'ml-auto flex shrink-0 items-center gap-1',
              trailingAlign === 'top' && 'mt-1.25 h-5 self-start',
              menu && 'group-focus-within/row:invisible group-hover/row:invisible',
              menuOpen && 'invisible',
            )}
          >
            {trailing}
          </span>
        ) : null}
      </button>
      {menu ? (
        <div
          className={cn(
            'absolute top-1/2 right-1.5 -translate-y-1/2 opacity-0 transition-opacity duration-(--duration-fast)',
            'group-focus-within/row:opacity-100 group-hover/row:opacity-100',
            menuOpen && 'opacity-100',
          )}
        >
          <Menu
            align="start"
            onOpenChange={setMenuOpen}
            trigger={
              <IconButton label={t('row.actions')} size="sm" className="hover:bg-active">
                <Ellipsis strokeWidth={1.75} />
              </IconButton>
            }
          >
            {menu}
          </Menu>
        </div>
      ) : null}
    </div>
  );

  return (
    <div className="relative" onDragOver={onDragOver} onDrop={onDrop}>
      {lineBefore ? <DropLine edge="top" /> : null}
      {menu ? <ContextMenu content={menu}>{row}</ContextMenu> : row}
      {below}
      {lineAfter ? <DropLine edge="bottom" /> : null}
    </div>
  );
}
