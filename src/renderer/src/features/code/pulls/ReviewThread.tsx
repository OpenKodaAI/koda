import { CircleCheck, FileCode2, RotateCcw } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ReviewCommentView } from '@/services/code';
import { useCommand, useQuery } from '@/services';
import { CommandError } from '../shared/CommandError';
import { Button } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';

import { CodeContext } from './CodeContext';
import { CommentBody } from './CommentBody';
import { ThreadReply, type ReplyDraft } from './ThreadReply';

export interface ReviewThreadProps {
  thread: ReviewCommentView;
  subject: { repoId: string; number: number };
  context?: boolean;
  cacheKey: string;
  userName: string;
}

/** An inline review comment with its replies, code context and Resolve. */
export function ReviewThread({ thread, subject, context, cacheKey, userName }: ReviewThreadProps) {
  const { t } = useTranslation('code');
  const resolve = useCommand('code.resolveThread');
  const reply = useCommand('code.replyThread');
  const resolved = thread.resolved ?? false;
  const [draft, setDraft] = useState<ReplyDraft>({ open: false, body: '' });
  /** The user's own choice for a resolved thread. */
  const [shown, setShown] = useState<boolean>();
  if (!resolved && shown !== undefined) setShown(undefined);
  const expanded = !resolved || (shown ?? (draft.open || !!draft.body.trim()));
  const replies = thread.replies ?? [];
  const input = thread.threadId ? { ...subject, threadId: thread.threadId } : undefined;
  const diff = useQuery(
    'code.pullDiff',
    { ...subject, path: thread.path ?? '' },
    { enabled: !!context && expanded && !!thread.path },
  );
  const file = context && diff.status === 'ready' ? diff.data : undefined;
  async function toggle() {
    if (!input || !(await resolve.run({ ...input, resolved: !resolved }))) return;
    setShown(undefined);
    setDraft((current) => (current.body.trim() ? current : { open: false, body: '' }));
  }
  async function send(body: string) {
    if (!input || !(await reply.run({ ...input, body }))) return;
    setDraft({ open: false, body: '' });
    setShown(true);
  }
  return (
    <article
      className={cn(
        'overflow-hidden rounded-lg border border-line bg-surface font-sans',
        resolved && 'bg-canvas',
      )}
    >
      <header className="flex h-9 items-center gap-2 border-b border-line px-3 text-xs">
        <FileCode2 strokeWidth={1.75} className="size-3.5 text-fg-muted" />
        <span className="min-w-0 truncate font-mono text-fg-secondary">
          {thread.path}
          <span className="text-fg-muted">:{thread.line}</span>
        </span>
        {resolved ? (
          <span className="inline-flex items-center gap-1 text-success">
            <CircleCheck strokeWidth={1.75} className="size-3.5" />
            {t('review.resolved')}
          </span>
        ) : null}
        <span className="flex-1" />
        {resolved ? (
          <Button size="sm" variant="ghost" onClick={() => setShown(!expanded)}>
            {expanded ? t('common:actions.collapse') : t('review.show')}
          </Button>
        ) : null}
      </header>
      {expanded ? (
        <>
          {file && thread.line ? (
            <CodeContext file={file} line={thread.line} side={thread.side} cacheKey={cacheKey} />
          ) : null}
          <div className="flex flex-col gap-3 p-3">
            <CommentBody comment={thread} />
            {replies.map((reply) => (
              <CommentBody key={reply.id} comment={reply} />
            ))}
            <CommandError error={resolve.error ?? reply.error} />
            {input && (
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  <ThreadReply
                    userName={userName}
                    draft={draft}
                    onDraft={setDraft}
                    busy={reply.state === 'pending'}
                    onSubmit={(body) => void send(body)}
                  />
                </div>
                <Button
                  size="md"
                  variant="secondary"
                  icon={
                    resolved ? <RotateCcw strokeWidth={1.75} /> : <CircleCheck strokeWidth={1.75} />
                  }
                  disabled={resolve.state === 'pending'}
                  onClick={() => void toggle()}
                >
                  {resolved ? t('review.unresolve') : t('review.resolve')}
                </Button>
              </div>
            )}
          </div>
        </>
      ) : null}
    </article>
  );
}
