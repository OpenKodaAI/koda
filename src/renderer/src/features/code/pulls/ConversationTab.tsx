import { GitMerge } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { PullRequestView as PullRequest } from '@/services/code';
import { prKey } from '../store/review-store';
import type { PagedQueryResult } from '@/services';
import { pullInput } from '@/services/code';
import { MoreRows } from '../shared/CodeQueryState';
import { CommentHandoff, CommentPicks } from './CommentHandoff';
import { CommentBox } from './CommentBox';
import { ReviewThread } from './ReviewThread';
import { TimelineEvent } from './TimelineEvent';
import { useCommentHandoff } from './use-comment-handoff';

export interface ConversationTabProps {
  pr: PullRequest;
  timeline: PagedQueryResult<unknown>;
  userName: string;
}

/** Description, timeline of reviews and threads, and the comment box. */
export function ConversationTab({ pr, userName, timeline: page }: ConversationTabProps) {
  const { t } = useTranslation('code');
  const handoff = useCommentHandoff(pr);
  const input = pullInput(pr.repoId, pr.number);
  const key = prKey(pr.repoId, pr.number);
  const timeline = [...pr.comments].sort((a, b) => a.at.localeCompare(b.at));
  const shown = timeline.reduce((n, c) => n + 1 + (c.replies?.length ?? 0), 0);
  const description = { id: 'description', author: pr.author, at: pr.createdAt, body: pr.body };

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-6 py-5">
      <TimelineEvent comment={{ ...description, review: undefined }} />
      {timeline.map((comment) => (
        <div className="space-y-2" key={comment.id}>
          {comment.path || comment.threadId ? (
            <div className="pl-11.5">
              <ReviewThread
                thread={comment}
                subject={input}
                context
                cacheKey={`${key}:${comment.path}`}
                userName={userName}
              />
            </div>
          ) : (
            <TimelineEvent comment={comment} />
          )}
          <CommentPicks handoff={handoff} comment={comment} />
        </div>
      ))}
      {pr.commentCount != null && pr.commentCount > shown && (
        <p className="text-xs text-fg-muted">
          {t('issues.partial', { shown, total: pr.commentCount })}
        </p>
      )}
      <MoreRows query={page} />
      {timeline.length > 0 && <CommentHandoff handoff={handoff} />}
      {pr.state === 'merged' ? (
        <div className="flex items-center gap-2 pl-2 text-sm text-fg-secondary">
          <span className="flex size-6 items-center justify-center rounded-full bg-ai-soft text-ai">
            <GitMerge strokeWidth={1.75} className="size-3.5" />
          </span>
          {t('pulls.mergedEvent', { branch: pr.targetBranch })}
        </div>
      ) : null}
      <div className="mt-2 border-t border-line pt-5">
        <CommentBox
          headSha={pr.headSha}
          repoId={pr.repoId}
          number={pr.number}
          userName={userName}
        />
      </div>
    </div>
  );
}
