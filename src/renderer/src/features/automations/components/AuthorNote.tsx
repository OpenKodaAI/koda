import { Bot } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/design-system/primitives';
import { ON_THIS_COMPUTER, type CoreTrigger } from '@/services';
import { ConfirmAuthorDialog } from './ConfirmAuthorDialog';

export interface AuthorNoteProps {
  id: string;
  name: string;
  text: string;
  trigger: CoreTrigger;
  /** Who runs it, when the screen knows. */
  agentName: string | undefined;
}

/** "Written by <agent>", with the review that makes the text the person's own (L18 §5.15). */
export function AuthorNote({ agentName, ...routine }: AuthorNoteProps) {
  const { t } = useTranslation('automations');
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-sm">
      <Bot strokeWidth={1.75} aria-hidden className="size-4 shrink-0 text-fg-muted" />
      <span className="min-w-0 flex-1">
        {agentName ? t('author.agentNamed', { name: agentName }) : t('author.agent')}
        {ON_THIS_COMPUTER ? null : (
          <span className="block text-xs text-fg-muted">{t('localOnly')}</span>
        )}
      </span>
      {ON_THIS_COMPUTER ? (
        <Button size="sm" onClick={() => setOpen(true)}>
          {t('author.review')}
        </Button>
      ) : null}
      <ConfirmAuthorDialog open={open} onOpenChange={setOpen} {...routine} />
    </div>
  );
}
