import { CircleCheck, FileWarning, MessageSquare } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { ReviewComment } from '@/domain';
import { Timestamp } from '@/design-system/primitives';
import { AuthorAvatar } from '../shared/AuthorAvatar';
import { Markdown } from '../shared/Markdown';

export interface TimelineEventProps {
  comment: ReviewComment;
}

const reviewIcon = {
  approved: <CircleCheck strokeWidth={1.75} className="size-3.5 text-success" />,
  'changes-requested': <FileWarning strokeWidth={1.75} className="size-3.5 text-danger" />,
  commented: <MessageSquare strokeWidth={1.75} className="size-3.5 text-fg-muted" />,
} as const;

/** A general comment or a review summary in the conversation timeline. */
export function TimelineEvent({ comment }: TimelineEventProps) {
  const { t } = useTranslation('code');
  const review = comment.review;
  return (
    <div className="flex gap-3">
      <AuthorAvatar author={comment.author} size="md" className="mt-1" />
      <div className="min-w-0 flex-1 overflow-hidden rounded-lg border border-line bg-surface">
        <header className="flex h-9 items-center gap-1.5 border-b border-line bg-raised/40 px-3 text-xs text-fg-muted">
          {review ? reviewIcon[review] : null}
          <span className="text-sm font-medium text-fg">{comment.author.name}</span>
          <span>{review ? t(`review.event.${review}`) : t('review.event.commented')}</span>
          <span aria-hidden>·</span>
          <Timestamp date={comment.at} />
        </header>
        <div className="px-3 py-2.5">
          <Markdown>{comment.body}</Markdown>
        </div>
      </div>
    </div>
  );
}
