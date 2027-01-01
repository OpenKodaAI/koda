import { useTranslation } from 'react-i18next';
import { useStore } from 'zustand';
import { PageNav } from '@/design-system/primitives';
import { editorPages, type EditorPage, type EditorPageId } from '../lib/sections';
import { useDraftStore } from '../store/draft-context';
import { dirtySections } from '../store/draft-store';

export interface EditorNavProps {
  value: EditorPageId;
  onSelect: (page: EditorPage) => void;
  compact: boolean;
}

/** The pages of the agent; a dot marks those with unsaved changes. */
export function EditorNav({ value, onSelect, compact }: EditorNavProps) {
  const { t } = useTranslation('agents');
  const store = useDraftStore();
  const dirty = useStore(store, (state) => [...dirtySections(state)].join(',')).split(',');
  return (
    <PageNav<EditorPageId>
      label={t('editor.sectionsLabel')}
      value={value}
      compact={compact}
      onSelect={(id) => {
        const page = editorPages.find((item) => item.id === id);
        if (page) onSelect(page);
      }}
      items={editorPages.map((page) => ({
        id: page.id,
        label: t(`pages.${page.id}`),
        mark: page.sections.some((section) => dirty.includes(section)) ? (
          <span
            role="img"
            className="size-1.5 shrink-0 rounded-full bg-warning-mark"
            aria-label={t('editor.unsaved')}
          />
        ) : null,
      }))}
    />
  );
}
