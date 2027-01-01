import { ArrowDownUp, ChevronsDownUp, ListFilter, Pencil, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  MenuItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSub,
  toast,
} from '@/design-system/primitives';
import type { SectionSort, SidebarSectionState } from '../lib/sidebar-model';
import { useSidebarStore } from '../lib/sidebar-store';
import { useSectionName } from '../hooks/use-section-name';

export interface SectionMenuProps {
  section: SidebarSectionState;
  onRename: () => void;
}

const sorts: SectionSort[] = ['manual', 'recent', 'unread', 'name'];
const icon = { strokeWidth: 1.75 } as const;

/** Items of a section header's ⋯ menu. */
export function SectionMenu({ section, onRename }: SectionMenuProps) {
  const { t } = useTranslation('sidebar');
  const store = useSidebarStore.getState;
  const name = useSectionName(section);

  const remove = () => {
    const snapshot = store().sections;
    store().deleteSection(section.id);
    toast({
      title: t('section.deleted', { name }),
      action: {
        label: t('common:actions.undo'),
        onClick: () => useSidebarStore.setState({ sections: snapshot }),
      },
    });
  };

  return (
    <>
      <MenuItem icon={<Pencil {...icon} />} onSelect={onRename}>
        {t('section.rename')}
      </MenuItem>
      <MenuSub label={t('section.sortBy')} icon={<ArrowDownUp {...icon} />}>
        <MenuRadioGroup
          value={section.sort ?? 'manual'}
          onValueChange={(value) => store().setSort(section.id, value as SectionSort)}
        >
          {sorts.map((sort) => (
            <MenuRadioItem key={sort} value={sort}>
              {t(`section.sort.${sort}`)}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuSub>
      <MenuItem
        icon={<ChevronsDownUp {...icon} />}
        onSelect={() => store().collapseOthers(section.id)}
      >
        {t('section.collapseOthers')}
      </MenuItem>
      <MenuItem
        icon={<ListFilter {...icon} />}
        onSelect={() => store().setUnreadOnly(!store().unreadOnly)}
      >
        {store().unreadOnly ? t('showAll') : t('unreadOnly')}
      </MenuItem>
      {section.kind === 'custom' ? (
        <>
          <MenuSeparator />
          <MenuItem icon={<Trash2 {...icon} />} tone="danger" onSelect={remove}>
            {t('section.delete')}
          </MenuItem>
        </>
      ) : null}
    </>
  );
}
