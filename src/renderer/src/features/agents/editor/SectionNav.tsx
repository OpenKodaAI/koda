import {
  Activity,
  Fingerprint,
  FileText,
  Gauge,
  HardDrive,
  ShieldCheck,
  TriangleAlert,
  type LucideIcon,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useStore } from 'zustand';
import { conceptIcons } from '@/design-system/icons';
import { Select } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { editorNavGroups, editorSections, type EditorSection } from '../lib/sections';
import { useDraftStore } from '../store/draft-context';
import { dirtySections } from '../store/draft-store';

const icons: Record<EditorSection, LucideIcon> = {
  overview: Activity,
  identity: Fingerprint,
  instructions: FileText,
  model: conceptIcons.model,
  memory: conceptIcons.memory,
  knowledge: conceptIcons.knowledge,
  tools: conceptIcons.tool,
  skills: conceptIcons.skill,
  routines: conceptIcons.routine,
  artifacts: conceptIcons.artifact,
  storage: HardDrive,
  permissions: ShieldCheck,
  limits: Gauge,
  danger: TriangleAlert,
};

export interface SectionNavProps {
  value: EditorSection;
  onChange: (section: EditorSection) => void;
}

/**
 * Sticky vertical nav; a dot marks sections with unsaved changes.
 * When the editor is narrow it folds to an icon rail (labels stay for screen readers and tooltips),
 * and on a phone to a list that opens.
 */
export function SectionNav({ value, onChange }: SectionNavProps) {
  const { t } = useTranslation('agents');
  const store = useDraftStore();
  const dirtyKey = useStore(store, (state) => [...dirtySections(state)].join(','));
  const dirty = new Set(dirtyKey.split(','));

  return (
    <>
      <div className="md:hidden">
        <Select
          className="w-full"
          aria-label={t('editor.sectionsLabel')}
          value={value}
          onValueChange={onChange}
          options={editorSections.map((section) => {
            const Icon = icons[section];
            return {
              value: section,
              label: t(`sections.${section}`),
              icon: <Icon strokeWidth={1.75} />,
            };
          })}
        />
      </div>
      <nav
        aria-label={t('editor.sectionsLabel')}
        className="sticky top-0 hidden w-8 shrink-0 self-start md:block @2xl:w-44"
      >
        <div className="flex flex-col gap-2 @2xl:gap-4">
          {editorNavGroups.map((group) => (
            <div key={group.id} className="flex flex-col gap-1">
              <h2
                id={`editor-nav-${group.id}`}
                className="sr-only px-2 text-2xs font-medium text-fg-muted @2xl:not-sr-only @2xl:px-2"
              >
                {t(`editor.nav.${group.id}`)}
              </h2>
              <ul className="flex flex-col gap-px" aria-labelledby={`editor-nav-${group.id}`}>
                {group.sections.map((section) => {
                  const Icon = icons[section];
                  const selected = section === value;
                  return (
                    <li key={section}>
                      <button
                        type="button"
                        aria-current={selected ? 'page' : undefined}
                        title={t(`sections.${section}`)}
                        onClick={() => onChange(section)}
                        className={cn(
                          'relative flex h-row w-full items-center gap-2.5 rounded-md px-2 text-sm outline-none',
                          'transition-colors duration-(--duration-fast) focus-visible:outline-2 focus-visible:outline-ring',
                          selected
                            ? 'bg-selected text-fg'
                            : 'text-fg-secondary hover:bg-hover hover:text-fg',
                          section === 'danger' && !selected && 'text-danger hover:text-danger',
                        )}
                      >
                        <Icon strokeWidth={1.75} className="size-4 shrink-0" />
                        <span className="sr-only flex-1 truncate text-left @2xl:not-sr-only">
                          {t(`sections.${section}`)}
                        </span>
                        {dirty.has(section) ? (
                          <span
                            role="img"
                            className="absolute top-1 right-1 size-1.5 rounded-full bg-warning @2xl:static"
                            aria-label={t('editor.unsaved')}
                          />
                        ) : null}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
      </nav>
    </>
  );
}
