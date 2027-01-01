import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { InfoTip } from '@/design-system/primitives';
import type { EditorSection } from '../lib/sections';

export interface SectionFrameProps {
  section: EditorSection;
  actions?: ReactNode;
  children: ReactNode;
}

/** Title, its explanation behind a mark, optional actions, then the section body. */
export function SectionFrame({ section, actions, children }: SectionFrameProps) {
  const { t } = useTranslation('agents');
  return (
    <section className="flex flex-col gap-6">
      <header className="flex min-h-control-md flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex flex-1 items-center gap-2">
          <h2 id={`section-${section}`} className="text-lg font-medium whitespace-nowrap">
            {t(`sections.${section}`)}
          </h2>
          <InfoTip side="right">{t(`sectionHints.${section}`)}</InfoTip>
        </div>
        {actions ? <div className="flex shrink-0 items-center gap-1.5">{actions}</div> : null}
      </header>
      {children}
    </section>
  );
}
