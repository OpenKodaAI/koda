import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { SegmentedControl, useField } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { formatTokens } from '@/shared/lib/format';
import { estimateTokens } from '../lib/tokens';
import { Markdown } from './Markdown';

export interface InstructionsEditorProps {
  value: string;
  onChange: (value: string) => void;
  /** Extra controls at the end of the toolbar (e.g. version history). */
  toolbarExtra?: ReactNode;
  minHeightClassName?: string;
  invalid?: boolean;
  id?: string;
}

/** Mono markdown editor with Edit/Preview and a token estimate. */
export function InstructionsEditor({
  value,
  onChange,
  toolbarExtra,
  minHeightClassName = 'min-h-72',
  invalid = false,
  id,
}: InstructionsEditorProps) {
  const { t, i18n } = useTranslation('agents');
  const [mode, setMode] = useState<'edit' | 'preview'>('edit');
  // Inside a `Field`: its label points here and its error message describes the textarea.
  const field = useField();
  const isInvalid = invalid || Boolean(field?.invalid);

  return (
    <div
      className={cn(
        'flex flex-col overflow-hidden rounded-lg border bg-surface transition-colors duration-(--duration-fast)',
        isInvalid ? 'border-danger-line' : 'border-line focus-within:border-line-strong',
      )}
    >
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-line px-2">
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
        <span className="text-xs text-fg-muted tabular">
          {t('instructions.tokens', { value: formatTokens(estimateTokens(value), i18n.language) })}
        </span>
        <span className="flex-1" />
        {toolbarExtra}
      </div>
      <div className={cn('relative', minHeightClassName)}>
        {mode === 'edit' ? (
          <textarea
            id={id ?? field?.id}
            value={value}
            onChange={(event) => onChange(event.target.value)}
            spellCheck={false}
            aria-label={t('instructions.title')}
            aria-invalid={isInvalid || undefined}
            aria-describedby={field?.describedBy}
            placeholder={t('instructions.placeholder')}
            className="absolute inset-0 size-full resize-none bg-transparent px-4 py-3 font-mono text-xs leading-5 text-fg outline-none placeholder:text-fg-faint"
          />
        ) : (
          <div className="absolute inset-0 overflow-auto px-4 py-3">
            <Markdown>{value || t('instructions.empty')}</Markdown>
          </div>
        )}
      </div>
    </div>
  );
}
