import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Avatar, Button, fieldBox, Textarea } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';

export interface NoteComposerProps {
  userName: string;
  line: number;
  onSubmit: (body: string) => Promise<boolean>;
  onCancel: () => void;
  onPublish?: (body: string) => Promise<boolean>;
}

/** Inline form for a new review note. ⌘↵ saves, Esc cancels. */
export function NoteComposer({ userName, line, onSubmit, onPublish, onCancel }: NoteComposerProps) {
  const { t } = useTranslation('code');
  const [body, setBody] = useState('');
  const [pending, setPending] = useState(false);
  async function submit(save = onSubmit) {
    if (!body.trim() || pending) return;
    setPending(true);
    try {
      if (await save(body.trim())) onCancel();
    } finally {
      setPending(false);
    }
  }
  return (
    <div
      className={cn('flex animate-fade-up gap-2.5 rounded-lg p-3 font-sans shadow-sm', fieldBox)}
    >
      <Avatar name={userName} size="sm" className="mt-1" />
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <Textarea
          variant="plain"
          autoFocus
          autoGrow
          minRows={2}
          maxRows={8}
          value={body}
          disabled={pending}
          maxLength={20000}
          aria-label={t('notes.label', { line })}
          placeholder={t('notes.placeholder')}
          onChange={(event) => setBody(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              void submit();
            }
            if (!pending && event.key === 'Escape') onCancel();
          }}
        />
        <div className="flex items-center justify-end gap-1.5">
          <span className="mr-auto text-xs text-fg-muted">{t('notes.onLine', { line })}</span>
          {onPublish && (
            <Button
              size="sm"
              variant="secondary"
              disabled={!body.trim() || pending}
              onClick={() => void submit(onPublish)}
            >
              {t('review.publish')}
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={onCancel} disabled={pending}>
            {t('common:actions.cancel')}
          </Button>
          <Button
            size="sm"
            variant="primary"
            disabled={!body.trim()}
            onClick={() => void submit()}
            loading={pending}
            kbd={['mod', 'Enter']}
          >
            {t('notes.add')}
          </Button>
        </div>
      </div>
    </div>
  );
}
