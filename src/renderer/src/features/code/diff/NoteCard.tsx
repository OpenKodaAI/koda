import { Check, Send, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { ReviewComment } from '@/domain';
import { Button, Timestamp } from '@/design-system/primitives';
import { AuthorAvatar } from '../shared/AuthorAvatar';
import { Markdown } from '../shared/Markdown';

export interface NoteCardProps {
  note: ReviewComment;
  /** Agent that "Send to agent" hands the note to. */
  agentName?: string;
  sent?: boolean;
  onSend?: () => void;
  onDelete?: () => void;
}

/** An inline review note under a diff line. */
export function NoteCard({ note, agentName, sent, onSend, onDelete }: NoteCardProps) {
  const { t } = useTranslation('code');
  return (
    <article className="animate-fade-up rounded-lg border border-line bg-surface p-3 font-sans shadow-sm">
      <header className="mb-1.5 flex items-center gap-2">
        <AuthorAvatar author={note.author} size="sm" />
        <span className="text-sm font-medium text-fg">{note.author.name}</span>
        {note.author.kind !== 'human' ? (
          <span className="text-2xs text-fg-muted">{t('review.agent')}</span>
        ) : null}
        <Timestamp date={note.at} className="text-xs text-fg-muted" />
      </header>
      <Markdown>{note.body}</Markdown>
      {onSend || onDelete ? (
        <footer className="mt-2 flex items-center gap-1.5">
          {onSend ? (
            sent ? (
              <span className="inline-flex items-center gap-1 text-xs text-success">
                <Check strokeWidth={1.75} className="size-3.5" />
                {agentName ? t('notes.sentTo', { name: agentName }) : t('notes.sent')}
              </span>
            ) : (
              <Button
                size="sm"
                variant="secondary"
                icon={<Send strokeWidth={1.75} />}
                onClick={onSend}
              >
                {agentName ? t('notes.sendTo', { name: agentName }) : t('notes.send')}
              </Button>
            )
          ) : null}
          {onDelete ? (
            <Button
              size="sm"
              variant="ghost"
              icon={<Trash2 strokeWidth={1.75} />}
              onClick={onDelete}
            >
              {t('common:actions.delete')}
            </Button>
          ) : null}
        </footer>
      ) : null}
    </article>
  );
}
