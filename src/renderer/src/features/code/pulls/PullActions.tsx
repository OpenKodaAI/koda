import { Ellipsis, GitBranchPlus, GitPullRequest, GitPullRequestClosed } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, IconButton, Menu, MenuItem } from '@/design-system/primitives';
import { useCommand } from '@/services';
import { pullInput, type Project, type PullRequestView as PullRequest } from '@/services/code';
import { NewWorktreeDialog } from '../projects/NewWorktreeDialog';
import { ProjectSettings } from '../projects/ProjectSettings';
import { CommandError } from '../shared/CommandError';
import { RequestReview } from './RequestReview';

export interface PullActionsProps {
  pr: PullRequest;
  repo: Project;
}

/** A pull request's actions beside its title; the merge itself lives in the side panel. */
export function PullActions({ pr, repo }: PullActionsProps) {
  const { t } = useTranslation('code');
  const update = useCommand('code.updatePull');
  const [dialog, open] = useState<'tree' | 'settings'>();
  const input = pullInput(repo.id, pr.number);
  const busy = update.state === 'pending';
  const closed = pr.state === 'closed';
  const settled = closed || pr.state === 'merged';
  return (
    <div className="flex shrink-0 flex-col items-end gap-1">
      <div className="flex items-center gap-1.5">
        {pr.state === 'draft' && (
          <Button
            size="sm"
            loading={busy}
            onClick={() => void update.run({ ...input, ready: true })}
          >
            {t('pulls.ready')}
          </Button>
        )}
        {!settled && <RequestReview pr={pr} repo={repo} onChoose={() => open('settings')} />}
        <Menu
          align="end"
          trigger={
            <IconButton size="sm" label={t('pulls.more')}>
              <Ellipsis strokeWidth={1.75} />
            </IconButton>
          }
        >
          <MenuItem icon={<GitBranchPlus strokeWidth={1.75} />} onSelect={() => open('tree')}>
            {t('trees.new')}
          </MenuItem>
          {pr.state !== 'merged' && (
            <MenuItem
              icon={
                closed ? (
                  <GitPullRequest strokeWidth={1.75} />
                ) : (
                  <GitPullRequestClosed strokeWidth={1.75} />
                )
              }
              disabled={busy}
              onSelect={() => void update.run({ ...input, state: closed ? 'open' : 'closed' })}
            >
              {t(closed ? 'pulls.reopen' : 'pulls.close')}
            </MenuItem>
          )}
        </Menu>
      </div>
      <CommandError error={update.error} />
      {dialog === 'tree' && (
        <NewWorktreeDialog
          repoId={repo.id}
          defaultBranch={repo.defaultBranch}
          initial={{ kind: 'pull', number: pr.number }}
          onClose={() => open(undefined)}
        />
      )}
      {dialog === 'settings' && (
        <ProjectSettings repoId={repo.id} onClose={() => open(undefined)} />
      )}
    </div>
  );
}
