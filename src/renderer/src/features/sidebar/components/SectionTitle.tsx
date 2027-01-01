import { ChevronRight, Ellipsis, Plus } from 'lucide-react';
import { useState, type DragEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { IconButton, Menu } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { commitDrop } from '../hooks/use-drop';
import { useSectionName } from '../hooks/use-section-name';
import { inLowerHalf, useSidebarDrag } from '../lib/drag-store';
import { acceptsKey, type SidebarSectionState } from '../lib/sidebar-model';
import { useSidebarStore } from '../lib/sidebar-store';
import { DropLine } from './DropLine';
import { InlineNameInput } from './InlineNameInput';
import { SectionMenu } from './SectionMenu';

export interface SectionTitleProps {
  section: SidebarSectionState;
  /** Position among sections (for reordering). */
  position: number;
  hasUnread: boolean;
  onAdd: () => void;
}

/** Section header: name, chevron and actions on hover, drag to reorder, drop rows at the end. */
export function SectionTitle({ section, position, hasUnread, onAdd }: SectionTitleProps) {
  const { t } = useTranslation('sidebar');
  const name = useSectionName(section);
  const [renaming, setRenaming] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const { toggleSection, renameSection } = useSidebarStore.getState();
  const { start, end, over } = useSidebarDrag.getState();
  const lineAt = useSidebarDrag((state) =>
    state.target?.type === 'section' ? state.target.index : null,
  );
  const dragging = useSidebarDrag(
    (state) => state.source?.type === 'section' && state.source.id === section.id,
  );

  const onDragOver = (event: DragEvent<HTMLDivElement>) => {
    const source = useSidebarDrag.getState().source;
    if (source?.type === 'section') {
      event.preventDefault();
      over({ type: 'section', index: position + (inLowerHalf(event) ? 1 : 0) });
    } else if (source?.type === 'row' && acceptsKey(section, source.key)) {
      event.preventDefault();
      over({
        type: 'row',
        sectionId: section.id,
        index: section.collapsed ? section.items.length : 0,
      });
    }
  };

  return (
    <div
      draggable={!renaming}
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', section.id);
        start({ type: 'section', id: section.id });
      }}
      onDragEnd={end}
      onDragOver={onDragOver}
      onDrop={(event) => {
        event.preventDefault();
        commitDrop();
      }}
      className={cn(
        'group/section relative mt-3 flex h-7 items-center gap-1 pr-1.5 pl-2',
        dragging && 'opacity-40',
      )}
    >
      {lineAt === position ? <DropLine edge="top" className="-top-1.5" /> : null}
      {renaming ? (
        <InlineNameInput
          initial={name}
          label={t('section.newName')}
          onCommit={(name) => {
            renameSection(section.id, name);
            setRenaming(false);
          }}
          onCancel={() => setRenaming(false)}
        />
      ) : (
        <button
          type="button"
          aria-expanded={!section.collapsed}
          aria-label={t('section.toggle', { name })}
          onClick={() => toggleSection(section.id)}
          onDoubleClick={() => section.kind === 'custom' && setRenaming(true)}
          className="flex h-6 min-w-0 flex-1 items-center gap-1 rounded-sm text-left text-2xs font-medium text-fg-muted outline-none hover:text-fg-secondary focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="truncate">{name}</span>
          <ChevronRight
            strokeWidth={2}
            aria-hidden
            className={cn(
              'size-3 shrink-0 opacity-0 transition-[transform,opacity] duration-(--duration-base) ease-out',
              'group-focus-within/section:opacity-100 group-hover/section:opacity-100',
              !section.collapsed && 'rotate-90',
            )}
          />
          {section.collapsed && hasUnread ? (
            <span
              role="img"
              aria-label={t('section.hasUnread')}
              className="size-1.5 shrink-0 rounded-full bg-fg"
            />
          ) : null}
        </button>
      )}
      <div
        className={cn(
          'flex items-center opacity-0 transition-opacity duration-(--duration-fast)',
          'group-focus-within/section:opacity-100 group-hover/section:opacity-100',
          (menuOpen || renaming) && 'opacity-100',
          renaming && 'hidden',
        )}
      >
        <IconButton size="sm" label={t('section.add', { name })} onClick={onAdd}>
          <Plus strokeWidth={1.75} />
        </IconButton>
        <Menu
          align="end"
          onOpenChange={setMenuOpen}
          trigger={
            <IconButton size="sm" label={t('section.actions', { name })}>
              <Ellipsis strokeWidth={1.75} />
            </IconButton>
          }
        >
          <SectionMenu section={section} onRename={() => setRenaming(true)} />
        </Menu>
      </div>
    </div>
  );
}
