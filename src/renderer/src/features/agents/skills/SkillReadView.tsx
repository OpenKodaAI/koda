import { FileText, Lock } from 'lucide-react';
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
    <section className="flex flex-col gap-1.5">
      <h3 className="text-sm font-medium text-fg-secondary">{title}</h3>
      {children}
    </section>
  );
}

/** A built-in skill: read-only, with a note on how to make an editable copy. */
export function SkillReadView({ skill }: SkillReadViewProps) {
  const { t } = useTranslation('agents');
  return (
    <div className="flex flex-col gap-6">
      <p className="flex items-start gap-2 rounded-lg bg-inset px-3 py-2.5 text-sm text-fg-secondary">
        <Lock strokeWidth={1.75} className="mt-0.5 size-4 shrink-0 text-fg-muted" />
        {t('skills.editor.readOnly')}
      </p>
      <Block title={t('skills.editor.name')}>
        <span className="font-mono text-xs text-fg">{skill.name}</span>
      </Block>
      <Block title={t('skills.editor.description')}>
        <p className="text-sm text-fg">{skill.description}</p>
      </Block>
      <Block title={t('skills.editor.instructions')}>
        <div className="rounded-md border border-line bg-surface px-3.5 py-2.5">
          <Markdown>{skill.instructions}</Markdown>
        </div>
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
