import { FileText, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { stagedFile } from './skill-commands';
import type { SkillFile } from '@/domain';
import { FileDrop, IconButton } from '@/design-system/primitives';
import { formatBytes } from '@/shared/lib/format';

export interface SkillFilesFieldProps {
  value: SkillFile[];
  onChange: (value: SkillFile[]) => void;
}

/** Reference material and scripts that ship with the skill. */
export function SkillFilesField({ value, onChange }: SkillFilesFieldProps) {
  const { t } = useTranslation('agents');
  const add = (files: File[]) => {
    const names = new Set(value.map((file) => file.name));
    onChange([...value, ...files.filter((file) => !names.has(file.name)).map(stagedFile)]);
  };

  return (
    <div role="group" aria-labelledby="skill-files-label" className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <span id="skill-files-label" className="text-sm font-medium text-fg-secondary">
          {t('skills.editor.files')}
        </span>
        <span className="text-xs text-fg-muted">{t('skills.editor.optional')}</span>
      </div>
      {value.length > 0 ? (
        <ul className="flex flex-col">
          {value.map((file) => (
            <li
              key={file.name}
              className="-mx-2 flex h-row items-center gap-2.5 rounded-md px-2 hover:bg-hover"
            >
              <FileText strokeWidth={1.75} className="size-4 shrink-0 text-fg-muted" />
              <span className="min-w-0 flex-1 truncate font-mono text-xs">{file.name}</span>
              <span className="text-xs text-fg-muted tabular">{formatBytes(file.sizeBytes)}</span>
              <IconButton
                size="xs"
                variant="ghost"
                label={t('skills.editor.removeFile', { name: file.name })}
                onClick={() => onChange(value.filter((item) => item.name !== file.name))}
              >
                <X strokeWidth={1.75} />
              </IconButton>
            </li>
          ))}
        </ul>
      ) : null}
      <FileDrop
        size="sm"
        multiple
        title={t('skills.editor.dropTitle')}
        hint={t('skills.editor.dropHint')}
        onFiles={add}
      />
    </div>
  );
}
