import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { InfoTip } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import type { EditorSection } from '../lib/sections';
import { useAlone } from './section-context';

export interface SectionFrameProps {
  section: EditorSection;
  /** What it holds says it all: the title is kept for a screen reader only. */
  untitled?: boolean;
  actions?: ReactNode;
  children: ReactNode;
}

/**
 * A section of an agent: its title, quiet under the title of the page or large when it is the
 * page, what it is about behind a mark, and its actions on the same line.
 */
export function SectionFrame({ section, untitled = false, actions, children }: SectionFrameProps) {
  const { t } = useTranslation('agents');
  const alone = useAlone();
  const Title = alone ? 'h2' : 'h3';
  return (
    <section className="flex flex-col gap-4" aria-labelledby={`section-${section}`}>
      <header
        data-tip-host
        className={cn(
          'group/tip flex min-h-control-md flex-wrap items-center gap-x-4 gap-y-2',
          untitled && 'sr-only',
        )}
      >
        <div className="flex flex-1 items-center gap-2">
          <Title
            id={`section-${section}`}
            className={
              alone
                ? 'text-2xl font-semibold tracking-tight whitespace-nowrap'
                : 'text-sm whitespace-nowrap text-fg-muted'
            }
          >
            {t(`sections.${section}`)}
          </Title>
          <InfoTip side="right">{t(`sectionHints.${section}`)}</InfoTip>
        </div>
        {actions ? <div className="flex shrink-0 items-center gap-1.5">{actions}</div> : null}
      </header>
      {children}
    </section>
  );
}
