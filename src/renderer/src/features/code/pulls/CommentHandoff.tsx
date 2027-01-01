import { Bot } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button, Checkbox } from '@/design-system/primitives';
import type { PullRequestView as PullRequest } from '@/services/code';
import { CommandError } from '../shared/CommandError';
import type { useCommentHandoff } from './use-comment-handoff';

type Handoff = ReturnType<typeof useCommentHandoff>;

/** "Send comments to agent", which turns into Cancel and Send (n) while comments are picked. */
export function CommentHandoff({ handoff }: { handoff: Handoff }) {
  const { t } = useTranslation('code');
  return (
    <div className="flex flex-col items-end gap-1">
      {handoff.picking ? (
        <div className="flex items-center gap-2" role="group" aria-label={t('review.pick')}>
          <span className="text-xs text-fg-muted">{t('review.pickHint')}</span>
          <Button size="sm" variant="ghost" disabled={handoff.busy} onClick={handoff.stop}>
            {t('common:actions.cancel')}
          </Button>
          <Button
            size="sm"
            variant="primary"
            icon={<Bot strokeWidth={1.75} />}
            loading={handoff.busy}
            disabled={!handoff.ready}
            onClick={() => void handoff.submit()}
          >
            {t('review.sendSelected', { count: handoff.count })}
          </Button>
        </div>
      ) : (
        <Button size="sm" variant="ghost" icon={<Bot strokeWidth={1.75} />} onClick={handoff.start}>
          {t('review.pick')}
        </Button>
      )}
      <CommandError error={handoff.error} />
    </div>
  );
}

/** The boxes of one comment and its replies; nothing unless comments are being picked. */
export function CommentPicks({
  handoff,
  comment,
}: {
  handoff: Handoff;
  comment: PullRequest['comments'][number];
}) {
  const { t } = useTranslation('code');
  if (!handoff.picking) return null;
  return (
    <div className="flex animate-fade-up flex-wrap gap-x-4 gap-y-1 pl-11.5">
      {[comment, ...(comment.replies ?? [])].map(({ id, author }) => (
        <Checkbox
          key={id}
          label={t('review.include', { name: author.name })}
          disabled={handoff.busy}
          checked={handoff.has(id)}
          onCheckedChange={(on) => handoff.toggle(id, on === true)}
        />
      ))}
    </div>
  );
}
