import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { IconButton } from '@/design-system/primitives';
import type { Message } from '@/domain';
import { toMessageView, useQuery, type InputOf } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';

type MessageId = InputOf<'messages.versions'>['messageId'];

export interface VersionSwitcherProps {
  /** The version in the conversation, the newest one. */
  message: Message;
  /** The version on screen. */
  shown: Message;
  onShow: (version: Message) => void;
}

/** `‹ 1 of 2 ›` under an answer that was retried: the earlier ones stay readable (L06 §5.7). */
export function VersionSwitcher({ message, shown, onShow }: VersionSwitcherProps) {
  const { t } = useTranslation('chat');
  const { data, error, refetch } = useQuery('messages.versions', {
    messageId: message.id as MessageId,
  });
  if (error && !data)
    return (
      <button
        type="button"
        onClick={() => void refetch()}
        className="mt-1.5 text-xs text-fg-muted underline underline-offset-2 hover:text-fg"
      >
        {t('versions.failed')}
      </button>
    );
  const versions = data?.filter((row) => row.status !== 'deleted') ?? [];
  if (versions.length < 2) return null;
  const at = versions.findIndex((row) => row.id === shown.id);
  const show = (index: number) => {
    const row = versions[index];
    // The newest one is the live message, with its blocks as they change.
    if (row) onShow(row.id === message.id ? message : toMessageView(row, translateMessage));
  };
  return (
    <div role="group" aria-label={t('versions.label')} className="mt-1.5 flex items-center gap-0.5">
      <IconButton
        label={t('versions.previous')}
        size="xs"
        disabled={at <= 0}
        onClick={() => show(at - 1)}
      >
        <ChevronLeft strokeWidth={1.75} />
      </IconButton>
      <span className="text-xs text-fg-muted tabular" aria-live="polite">
        {t('versions.position', { index: at + 1, count: versions.length })}
      </span>
      <IconButton
        label={t('versions.next')}
        size="xs"
        disabled={at >= versions.length - 1}
        onClick={() => show(at + 1)}
      >
        <ChevronRight strokeWidth={1.75} />
      </IconButton>
    </div>
  );
}
