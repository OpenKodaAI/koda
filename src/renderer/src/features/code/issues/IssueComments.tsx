import { useTranslation } from 'react-i18next';
import type { IssueComment } from '@/domain';
import { AgentAvatar } from '@/design-system/mascots';
import { Avatar, SectionHeader, Timestamp } from '@/design-system/primitives';
import { useAgents } from '../hooks/use-agents';
import { Markdown } from '../shared/Markdown';

export interface IssueCommentsProps {
  comments: IssueComment[];
}

/** The issue's comment thread, oldest first, as synced from its tracker. */
export function IssueComments({ comments }: IssueCommentsProps) {
  const { t } = useTranslation('code');
  const { byId } = useAgents();
  const byName = new Map([...byId.values()].map((agent) => [agent.name, agent]));

  return (
    <section className="-mx-2 flex flex-col gap-1">
      <SectionHeader title={t('issues.comments')} count={comments.length} />
      {comments.length === 0 ? (
        <p className="px-2 text-sm text-fg-muted">{t('issues.noComments')}</p>
      ) : (
        <ol className="flex flex-col gap-4 px-2">
          {[...comments]
            .sort((a, b) => a.at.localeCompare(b.at))
            .map((comment) => {
              const agent = byName.get(comment.author);
              return (
                <li key={comment.id} className="flex gap-2.5">
                  {agent ? (
                    <AgentAvatar agent={agent} size="sm" showStatus={false} label={null} />
                  ) : (
                    <Avatar name={comment.author} size="sm" aria-hidden />
                  )}
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <div className="flex items-center gap-1.5 text-xs">
                      <span className="font-medium text-fg">{comment.author}</span>
                      <Timestamp date={comment.at} className="text-fg-muted" />
                    </div>
                    <Markdown className="text-sm text-fg-secondary">{comment.body}</Markdown>
                  </div>
                </li>
              );
            })}
        </ol>
      )}
    </section>
  );
}
