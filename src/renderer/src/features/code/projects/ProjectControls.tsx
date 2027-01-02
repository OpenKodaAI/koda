import { Ellipsis, GitBranchPlus, Settings2, ShieldAlert } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { lazyPart } from '@/shared/feature';
import { useDates } from '@/shared/preferences';
import { useNavigate } from 'react-router';
import { Button, IconButton, Menu, MenuItem } from '@/design-system/primitives';
import { useCommand } from '@/services';
import { GitProfileSubmenu } from '../shared/GitProfileSubmenu';
import { hasGit, projectInput, type Project, type RepoDetails } from '@/services/code';

// The sidebar is there from the start; its dialogs are not.
const ProjectSettings = lazyPart(() => import('./ProjectSettings'), 'ProjectSettings');
const NewWorktreeDialog = lazyPart(() => import('./NewWorktreeDialog'), 'NewWorktreeDialog');

export type ProjectDialog = 'settings' | 'new';
type ProjectProps = { repo: Pick<Project, 'id' | 'defaultBranch' | 'git'> };
export function ProjectMenuItems({
  repo,
  open,
}: ProjectProps & { open: (dialog: ProjectDialog) => void }) {
  const { t } = useTranslation('code');
  return (
    <>
      {hasGit(repo) && (
        <MenuItem icon={<GitBranchPlus strokeWidth={1.75} />} onSelect={() => open('new')}>
          {t('trees.new')}
        </MenuItem>
      )}
      <MenuItem icon={<Settings2 strokeWidth={1.75} />} onSelect={() => open('settings')}>
        {t('projects.settings')}
      </MenuItem>
    </>
  );
}
export function ProjectDialogs({
  repo,
  dialog,
  onClose,
}: ProjectProps & { dialog?: ProjectDialog; onClose: () => void }) {
  if (dialog === 'settings') return <ProjectSettings repoId={repo.id} onClose={onClose} />;
  if (dialog === 'new')
    return (
      <NewWorktreeDialog repoId={repo.id} defaultBranch={repo.defaultBranch} onClose={onClose} />
    );
  return null;
}
/** What a project is asked to do now and then, in one menu. A project to review says so in sight. */
export function ProjectControls({ repo }: { repo: Project<RepoDetails> }) {
  const { t } = useTranslation('code');
  const [dialog, open] = useState<ProjectDialog>();
  return (
    <>
      {repo.trust === 'untrusted' && (
        <Button
          size="sm"
          icon={<ShieldAlert strokeWidth={1.75} className="text-warning" />}
          title={t('review.required')}
          onClick={() => open('settings')}
        >
          {t('review.short')}
        </Button>
      )}
      <Menu
        align="end"
        trigger={
          <IconButton label={t('header.more')}>
            <Ellipsis strokeWidth={1.75} />
          </IconButton>
        }
      >
        <ProjectMenuItems repo={repo} open={open} />
        {/* The header button says it from a tablet up. */}
        {hasGit(repo) && (
          <div className="md:hidden">
            <GitProfileSubmenu repo={repo} />
          </div>
        )}
      </Menu>
      <ProjectDialogs repo={repo} dialog={dialog} onClose={() => open(undefined)} />
    </>
  );
}

export function ForgeNotice({ repo }: { repo: Project<RepoDetails> }) {
  const { t } = useTranslation('code');
  const dates = useDates();
  const navigate = useNavigate();
  const refresh = useCommand('code.refreshForge');
  const { state, resetAt } = repo.forgeStatus;
  if (state === 'ok' || repo.host === 'local') return null;
  return (
    <div
      className="flex flex-wrap items-center gap-2 px-4 py-1 text-xs text-fg-muted"
      role="status"
    >
      <span className="rounded-full bg-hover px-2 py-1">{t(`forge.${state}`)}</span>
      {resetAt && <span>{t('forge.reset', { time: dates.dateTime(resetAt) })}</span>}
      {state === 'expired' || state === 'no-account' ? (
        <Button size="sm" variant="ghost" onClick={() => void navigate('/integrations')}>
          {t('forge.connect')}
        </Button>
      ) : (
        <Button
          size="sm"
          variant="ghost"
          loading={refresh.state === 'pending'}
          onClick={() => void refresh.run(projectInput(repo.id))}
        >
          {t('common:actions.retry')}
        </Button>
      )}
    </div>
  );
}
