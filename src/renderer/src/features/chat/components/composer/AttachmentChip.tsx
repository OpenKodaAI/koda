import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { MessageAttachment } from '@/domain';
import { cn } from '@/shared/lib/cn';
import { formatBytes } from '@/shared/lib/format';
import { middleTruncate } from '../blocks/simple/file-kind';
import { FileMark } from '../blocks/simple/FileMark';

export interface AttachmentChipProps {
  attachment: MessageAttachment;
  /** Opens a preview (the artifact viewer); without it the chip is plain content. */
  onOpen?: () => void;
  onRemove?: () => void;
  className?: string;
}

/** A file attached to a message: format mark, middle-truncated name, size, optional remove. */
export function AttachmentChip({ attachment, onOpen, onRemove, className }: AttachmentChipProps) {
  const { t, i18n } = useTranslation('chat');
  const body = (
    <>
      <FileMark name={attachment.name} mime={attachment.mime} size="sm" />
      <span className="min-w-0 truncate text-sm text-fg" title={attachment.name}>
        <span aria-hidden>{middleTruncate(attachment.name, 30)}</span>
        <span className="sr-only">{attachment.name}</span>
      </span>
      {attachment.sizeBytes > 0 ? (
        <span className="shrink-0 text-xs text-fg-muted tabular">
          {formatBytes(attachment.sizeBytes, i18n.language)}
        </span>
      ) : null}
    </>
  );
  const inner = 'flex min-w-0 items-center gap-2 pl-1.5';
  return (
    <span
      className={cn(
        'inline-flex h-9 max-w-72 items-center rounded-lg bg-hover text-left',
        !onRemove && 'pr-2.5',
        onOpen && 'transition-colors duration-(--duration-fast) hover:bg-active',
        className,
      )}
    >
      {onOpen ? (
        <button
          type="button"
          onClick={onOpen}
          className={cn(inner, 'h-full cursor-pointer rounded-lg pr-0.5')}
        >
          {body}
        </button>
      ) : (
        <span className={inner}>{body}</span>
      )}
      {onRemove ? (
        <button
          type="button"
          aria-label={t('composer.removeAttachment', { name: attachment.name })}
          onClick={onRemove}
          className="mx-1 flex size-6 shrink-0 items-center justify-center rounded-sm text-fg-muted transition-colors duration-(--duration-fast) hover:bg-hover hover:text-fg"
        >
          <X strokeWidth={1.75} className="size-3.5" />
        </button>
      ) : null}
    </span>
  );
}
