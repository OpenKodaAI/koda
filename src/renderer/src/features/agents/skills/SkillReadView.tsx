import { FileText } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { Skill } from '@/domain';
import { BrandIcon, brandLabel } from '@/design-system/brands';
import { formatBytes } from '@/shared/lib/format';
import { Markdown } from '../common/Markdown';

export interface SkillReadViewProps {
  skill: Skill;
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm text-fg-muted">{title}</h3>
      {children}
    </section>
  );
}

/** A built-in skill, to read: the button below makes an editable copy. */
export function SkillReadView({ skill }: SkillReadViewProps) {
  const { t } = useTranslation('agents');
  return (
    <div className="flex flex-col gap-8">
      <p className="text-base text-fg-secondary">{skill.description}</p>
      <Block title={t('skills.editor.instructions')}>
        <Markdown>{skill.instructions}</Markdown>
      </Block>
      {skill.tools.length > 0 ? (
        <Block title={t('skills.editor.tools')}>
          <div className="flex flex-wrap gap-3 text-sm">
            {skill.tools.map((id) => (
              <span key={id} className="flex items-center gap-1.5">
                <BrandIcon brand={id} size={14} label={null} className="text-fg-muted" />
                {brandLabel(id)}
              </span>
            ))}
          </div>
        </Block>
      ) : null}
      {skill.files.length > 0 ? (
        <Block title={t('skills.editor.files')}>
          <ul className="flex flex-col">
            {skill.files.map((file) => (
              <li key={file.name} className="flex h-row items-center gap-2.5">
                <FileText strokeWidth={1.75} className="size-4 text-fg-muted" />
                <span className="min-w-0 flex-1 truncate font-mono text-xs">{file.name}</span>
                <span className="text-xs text-fg-muted tabular">{formatBytes(file.sizeBytes)}</span>
              </li>
            ))}
          </ul>
        </Block>
      ) : null}
    </div>
  );
}
