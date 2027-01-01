import { Command } from 'cmdk';
import { ArrowRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { PaletteSection } from '../hooks/use-palette-sections';
import type { SearchItem } from '../lib/results';
import type { Scope } from '../lib/scope';
import { GroupHeading } from './GroupHeading';
import { ResultRow } from './ResultRow';

export interface ResultSectionsProps {
  sections: PaletteSection[];
  /** Section holding the active row; its header shows the Tab hint. */
  activeSection?: string;
  onPick: (item: SearchItem) => void;
  onScope: (scope: Scope) => void;
}

/** Grouped result rows, with "Show all" under groups that were cut at the limit. */
export function ResultSections({ sections, activeSection, onPick, onScope }: ResultSectionsProps) {
  const { t } = useTranslation('search');
  return (
    <>
      {sections.map((section) => (
        <Command.Group
          key={section.id}
          value={section.id}
          heading={
            <GroupHeading
              label={section.label}
              tone={section.tone}
              filterHint={!!section.scope && activeSection === section.id}
            />
          }
          className="px-2 pb-1"
        >
          {section.rows.map((row) => (
            <ResultRow
              key={row.value}
              value={row.value}
              item={row.item}
              ranges={row.ranges}
              onPick={onPick}
            />
          ))}
          {section.more && section.scope ? (
            <Command.Item
              value={`more:${section.id}`}
              onSelect={() => section.scope && onScope(section.scope)}
              className="flex h-8 animate-fade-in cursor-default items-center gap-1.5 rounded-md pl-12 text-xs text-fg-muted outline-none data-[selected=true]:bg-hover data-[selected=true]:text-fg"
            >
              {t('showAll', { count: section.more })}
              <ArrowRight strokeWidth={1.75} className="size-3.5" />
            </Command.Item>
          ) : null}
        </Command.Group>
      ))}
    </>
  );
}
