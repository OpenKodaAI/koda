import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { SegmentedControl, Textarea } from '@/design-system/primitives';
import { formatTokens } from '@/shared/lib/format';
import { Markdown } from '../common/Markdown';
import { estimateTokens } from '../lib/tokens';

export interface SkillInstructionsFieldProps {
  value: string;
  onChange: (value: string) => void;
}

/** Markdown instructions: a mono textarea that grows, with a rendered preview one click away. */
export function SkillInstructionsField({ value, onChange }: SkillInstructionsFieldProps) {
  const { t, i18n } = useTranslation('agents');
  const [mode, setMode] = useState<'edit' | 'preview'>('edit');
  const id = useId();
  const hintId = `${id}-hint`;

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={id} className="text-sm font-medium text-fg-secondary">
          {t('skills.editor.instructions')}
        </label>
        <SegmentedControl
          size="sm"
          value={mode}
          onValueChange={setMode}
          aria-label={t('instructions.mode')}
          options={[
            { value: 'edit', label: t('instructions.edit') },
            { value: 'preview', label: t('instructions.preview') },
          ]}
        />
      </div>
      {mode === 'edit' ? (
        <Textarea
          id={id}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          spellCheck={false}
          minRows={10}
          maxRows={28}
          aria-describedby={hintId}
          placeholder={t('skills.editor.instructionsPlaceholder')}
          className="px-3.5 py-2.5 font-mono text-xs leading-5"
        />
      ) : (
        <div className="min-h-40 rounded-md border border-line bg-surface px-3.5 py-2.5">
          {value.trim() ? (
            <Markdown>{value}</Markdown>
          ) : (
            <p className="text-sm text-fg-muted">{t('skills.editor.previewEmpty')}</p>
          )}
        </div>
      )}
      <p id={hintId} className="text-xs text-fg-muted">
        {value.trim()
          ? t('skills.editor.instructionsHint', {
              value: formatTokens(estimateTokens(value), i18n.language),
            })
          : t('skills.editor.instructionsHintEmpty')}
      </p>
    </div>
  );
}
