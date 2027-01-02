import { ArrowUp } from 'lucide-react';
import { useState, type FormEvent, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { Agent } from '@/domain';
import { Button, fieldBox, IconButton, Kbd } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { MentionTextarea } from './MentionTextarea';

export interface CommentBoxProps {
  /** Answers whether the comment was stored: a refused one stays in the field. */
  onSubmit: (text: string, reopenAndStart: boolean) => Promise<boolean>;
  /** Who `@` can mention. */
  agents: Agent[];
  /** The task is closed and has an agent: a comment can also put it back to work. */
  canReopen: boolean;
}

const COMMENT_MAX = 10_000;

/**
 * "Comment or tell the agent what to do…" — Enter sends, Shift+Enter breaks the line, `@` mentions
 * an agent.
 */
export function CommentBox({ onSubmit, agents, canReopen }: CommentBoxProps) {
  const { t } = useTranslation('tasks');
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const empty = !text.trim();

  const send = async (reopen: boolean) => {
    const value = text.trim();
    if (!value || sending) return;
    setSending(true);
    const stored = await onSubmit(value, reopen);
    setSending(false);
    if (stored) setText((now) => (now.trim() === value ? '' : now));
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void send(false);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void send(false);
    }
  };

  return (
    <form onSubmit={submit} className={cn('flex w-full flex-col gap-1 rounded-lg p-1.5', fieldBox)}>
      <MentionTextarea
        variant="plain"
        value={text}
        onValueChange={setText}
        agents={agents}
        placement="above"
        onKeyDown={onKeyDown}
        placeholder={t('activity.placeholder')}
        aria-label={t('activity.placeholder')}
        maxLength={COMMENT_MAX}
        autoGrow
        minRows={1}
        maxRows={6}
        className="px-1.5 py-1"
      />
      <div className="flex items-center justify-between gap-2 pl-1.5">
        <span className="text-2xs text-fg-muted touch:hidden">
          <Kbd keys={['enter']} bare /> {t('activity.toSend')}
        </span>
        <span className="flex-1" />
        {canReopen ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={empty || sending}
            onClick={() => void send(true)}
          >
            {t('activity.reopenAndStart')}
          </Button>
        ) : null}
        <IconButton
          type="submit"
          label={t('activity.send')}
          size="sm"
          variant="primary"
          disabled={empty || sending}
        >
          <ArrowUp strokeWidth={1.75} />
        </IconButton>
      </div>
    </form>
  );
}
