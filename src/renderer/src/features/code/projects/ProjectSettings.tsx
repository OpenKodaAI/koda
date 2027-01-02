import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { Button, ConfirmDialog, Dialog, Field, Input } from '@/design-system/primitives';
import { useCommand, useDataLayer } from '@/services';
import { hasGit, projectInput, useProject, type Project, type RepoDetails } from '@/services/code';
import { CodeQueryState } from '../shared/CodeQueryState';
import { CommandError } from '../shared/CommandError';
import { AgentChoice } from './AgentChoice';
import { ProjectReview } from './ProjectReview';
import { WorktreeActions } from './WorktreeActions';

type Props = { repoId: string; onClose: () => void; changed?: boolean };
export function ProjectSettings({ repoId, onClose, changed }: Props) {
  const { t } = useTranslation('code');
  const local = useDataLayer().target !== 'pwa';
  const query = useProject(repoId, local);
  const repo = query.data;
  return (
    <Dialog
      open
      size="md"
      title={t(changed ? 'review.changed' : 'projects.settings')}
      description={repo?.name}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      closeLabel={t('common:actions.close')}
    >
      <div className="flex flex-col gap-5">
        <CodeQueryState query={query} />
        {repo && (
          <>
            {local && repo.preview ? (
              <ProjectReview
                key={repo.preview.reviewHash}
                repo={repo}
                preview={repo.preview}
                disabled={query.refetching || !!query.error}
                refresh={() => void query.refetch()}
              />
            ) : (
              <p className="text-sm text-fg-muted">{t('projects.desktop')}</p>
            )}
            <ProjectOptions repo={repo} onClose={onClose} local={local} key={repo.remoteName} />
            {hasGit(repo) && (
              <>
                <h3 className="text-sm font-semibold">{t('header.worktrees')}</h3>
                {repo.worktrees.map((tree) => (
                  <WorktreeActions key={tree.id} repo={repo} worktree={tree} onClose={onClose} />
                ))}
              </>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}

function ProjectOptions({
  repo,
  onClose,
  local,
}: {
  repo: Project<RepoDetails>;
  onClose: () => void;
  local: boolean;
}) {
  const { t } = useTranslation('code');
  const navigate = useNavigate();
  const [remote, setRemote] = useState(repo.remoteName);
  const [confirm, setConfirm] = useState(false);
  const update = useCommand('code.updateProject');
  const remove = useCommand('code.removeProject');
  const input = projectInput(repo.id);
  const pending = update.state === 'pending';
  async function forget() {
    if (!(await remove.run(input))) return;
    onClose();
    void navigate('/code');
  }
  return (
    <section className="flex flex-col gap-3 pt-4">
      {hasGit(repo) && (
        <>
          <AgentChoice
            label={t('projects.reviewer')}
            disabled={pending}
            value={repo.reviewerAgentId}
            onChange={(reviewerAgentId) => void update.run({ ...input, reviewerAgentId })}
          />
          <AgentChoice
            label={t('projects.ci')}
            disabled={pending}
            value={repo.ciAgentId}
            onChange={(ciAgentId) => void update.run({ ...input, ciAgentId })}
          />
          <Field label={t('projects.remote')}>
            <div className="flex items-center gap-2">
              <Input
                value={remote}
                disabled={pending}
                maxLength={256}
                onChange={(e) => setRemote(e.target.value)}
              />
              <Button
                disabled={pending || !remote.trim() || remote.trim() === repo.remoteName}
                onClick={() => void update.run({ ...input, remoteName: remote.trim() })}
              >
                {t('common:actions.save')}
              </Button>
            </div>
          </Field>
        </>
      )}
      <CommandError error={update.error ?? remove.error} />
      {local && (
        <Button className="self-start text-danger" variant="ghost" onClick={() => setConfirm(true)}>
          {t('projects.remove')}
        </Button>
      )}
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={t('projects.remove')}
        description={t('projects.removeHint', { name: repo.name })}
        confirmLabel={t('projects.remove')}
        cancelLabel={t('common:actions.cancel')}
        onConfirm={forget}
      />
    </section>
  );
}
