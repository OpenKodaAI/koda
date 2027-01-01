import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from '@/design-system/primitives';
import { useCommand } from '@/services';
import { pullInput, type PullRequestView as PullRequest } from '@/services/code';

/** Most comments one hand-over may carry. */
const LIMIT = 1000;

/** Picking comments of a pull request to hand to the agent. The boxes show only while picking. */
export function useCommentHandoff(pr: PullRequest) {
  const { t } = useTranslation('code');
  const send = useCommand('code.sendCommentsToAgent');
  const [chosen, choose] = useState<string[]>();
  // A refresh can take a comment away: only what is still there counts.
  const ids = pr.comments
    .flatMap((comment) => [comment, ...(comment.replies ?? [])])
    .filter((comment) => chosen?.includes(comment.id))
    .map((comment) => comment.id);
  const busy = send.state === 'pending';
  return {
    picking: chosen !== undefined,
    count: ids.length,
    busy,
    ready: ids.length > 0 && ids.length <= LIMIT && !busy,
    error: send.error,
    has: (id: string) => chosen?.includes(id) ?? false,
    start: () => choose([]),
    stop: () => choose(undefined),
    toggle: (id: string, on: boolean) =>
      choose((old = []) => (on ? [...old, id] : old.filter((item) => item !== id))),
    submit: async () => {
      if (!(await send.run({ ...pullInput(pr.repoId, pr.number), commentIds: ids }))) return;
      choose(undefined);
      toast({ title: t('notes.sent'), tone: 'success' });
    },
  };
}
