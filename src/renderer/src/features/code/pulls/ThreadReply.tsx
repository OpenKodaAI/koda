import { useTranslation } from 'react-i18next';
import { Avatar, Button, Textarea } from '@/design-system/primitives';

export interface ReplyDraft {
  open: boolean;
  body: string;
}

export interface ThreadReplyProps {
  userName: string;
  /** Held by the thread, so that collapsing it does not lose the text. */
  draft: ReplyDraft;
  onDraft: (draft: ReplyDraft) => void;
  busy: boolean;
  onSubmit: (body: string) => void;
}

/** Collapsed "Reply…" field that expands into a small composer. */
export function ThreadReply({ userName, draft, onDraft, busy, onSubmit }: ThreadReplyProps) {
  const { t } = useTranslation('code');
  const { open, body } = draft;
  const setOpen = (next: boolean) => onDraft({ open: next, body });
  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex h-10 w-full items-center gap-2.5 rounded-full bg-control px-2.5 text-left text-sm text-fg-muted transition-colors duration-(--duration-fast) hover:bg-control-hover"
      >
        <Avatar name={userName} size="xs" />
        {t('review.replyPlaceholder')}
      </button>
    );
  }
  function submit() {
    if (!busy && body.trim()) onSubmit(body.trim());
  }
  return (
    <div className="flex flex-col gap-2">
      <Textarea
        autoFocus
        autoGrow
        minRows={2}
        value={body}
        disabled={busy}
        maxLength={131072}
        aria-label={t('review.reply')}
        placeholder={t('review.replyPlaceholder')}
        onChange={(event) => onDraft({ open, body: event.target.value })}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            submit();
          }
          if (event.key === 'Escape') setOpen(false);
        }}
      />
      <div className="flex justify-end gap-1.5">
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => setOpen(false)}>
          {t('common:actions.cancel')}
        </Button>
        <Button size="sm" variant="primary" disabled={!body.trim()} loading={busy} onClick={submit}>
          {t('review.reply')}
        </Button>
      </div>
    </div>
  );
}
