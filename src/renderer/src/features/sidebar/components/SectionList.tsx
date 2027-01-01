import { Plus } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { useLayout } from '@/shared/layout';
import { commitDrop } from '../hooks/use-drop';
import { useCreateDialog } from '../lib/create-dialog-store';
import { useSidebarDrag } from '../lib/drag-store';
import type { SidebarSectionState } from '../lib/sidebar-model';
import { useSidebarStore } from '../lib/sidebar-store';
import { DropLine } from './DropLine';
import { InlineNameInput } from './InlineNameInput';
import { SectionView } from './SectionView';

export interface SectionListProps {
  sections: SidebarSectionState[];
}

/** All user sections in order, then the quiet "New section" row. */
export function SectionList({ sections }: SectionListProps) {
  const { t } = useTranslation('sidebar');
  const navigate = useNavigate();
  const setSearchOpen = useLayout((state) => state.setSearchOpen);
  const openDialog = useCreateDialog((state) => state.open);
  const addSection = useSidebarStore((state) => state.addSection);
  const [naming, setNaming] = useState(false);
  const endLine = useSidebarDrag(
    (state) => state.target?.type === 'section' && state.target.index === sections.length,
  );

  const onAdd = (section: SidebarSectionState) => {
    if (section.kind === 'agents') navigate('/agents/new');
    else if (section.kind === 'channels') openDialog('channel');
    else if (section.kind === 'projects') openDialog('project');
    else setSearchOpen(true);
  };

  return (
    <div className="flex flex-col">
      {sections.map((section, position) => (
        <SectionView key={section.id} section={section} position={position} onAdd={onAdd} />
      ))}
      <div
        className="relative mt-3"
        onDragOver={(event) => {
          if (useSidebarDrag.getState().source?.type !== 'section') return;
          event.preventDefault();
          useSidebarDrag.getState().over({ type: 'section', index: sections.length });
        }}
        onDrop={(event) => {
          event.preventDefault();
          commitDrop();
        }}
      >
        {endLine ? <DropLine edge="top" className="-top-1.5" /> : null}
        {naming ? (
          <div className="flex h-7 items-center px-2">
            <InlineNameInput
              initial={t('section.defaultName')}
              label={t('section.newName')}
              onCommit={(name) => {
                addSection(name);
                setNaming(false);
              }}
              onCancel={() => setNaming(false)}
            />
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setNaming(true)}
            className="flex h-7 w-full items-center gap-1.5 rounded-md px-2 text-2xs font-medium text-fg-muted transition-colors duration-(--duration-fast) outline-none hover:bg-hover hover:text-fg-secondary focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Plus strokeWidth={1.75} className="size-3" />
            {t('section.new')}
          </button>
        )}
      </div>
    </div>
  );
}
