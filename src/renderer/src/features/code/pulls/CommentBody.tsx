import { useTranslation } from 'react-i18next';
import type { ReviewComment } from '@/domain';
import { Timestamp } from '@/design-system/primitives';
import { AuthorAvatar } from '../shared/AuthorAvatar';
import { Markdown } from '../shared/Markdown';

export interface CommentBodyProps {
  comment: ReviewComment;
}

/** Author line + markdown body, used for thread comments and replies. */
export function CommentBody({ comment }: CommentBodyProps) {
  const { t } = useTranslation('code');
  return (
    <div className="flex gap-2.5">
      <AuthorAvatar author={comment.author} size="sm" className="mt-0.5" />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex items-center gap-1.5 text-xs">
          <span className="text-sm font-medium text-fg">{comment.author.name}</span>
          {comment.author.kind !== 'human' ? (
            <span className="text-fg-muted">{t(`authorKind.${comment.author.kind}`)}</span>
          ) : null}
          <Timestamp date={comment.at} className="text-fg-muted" />
        </div>
        <Markdown>{comment.body}</Markdown>
      </div>
    </div>
  );
}
