import { GitBranchPlus } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Menu, MenuItem, MenuLabel, toast } from '@/design-system/primitives';
import { coreEntityId, type TaskView } from '@/services';
import { hasGit, useProjects } from '@/services/code';
import { onTask } from '../store/task-commands';

/** Makes the task's branch. The Core names it; a task without a project asks which one first. */
export function CreateBranch({ task }: { task: TaskView }) {
  const { t } = useTranslation('tasks');
  const projects = (useProjects().data ?? []).filter(hasGit);
  const [busy, setBusy] = useState(false);

  const create = async (repoId?: string) => {
    setBusy(true);
    const made = await onTask(
      task.id,
      'tasks.createBranch',
      repoId ? { repoId: coreEntityId('rep', repoId) as NonNullable<TaskView['repoId']> } : {},
    );
    setBusy(false);
    if (made) toast({ title: t('dev.branchCreated', { name: made.branch }), tone: 'success' });
  };
  const button = (
    <Button
      size="xs"
      variant="ghost"
      icon={<GitBranchPlus strokeWidth={1.75} />}
      disabled={busy || (!task.repoId && projects.length === 0)}
      onClick={
        task.repoId || projects.length === 1
          ? () => void create(task.repoId ? undefined : projects[0]?.id)
          : undefined
      }
    >
      {t('dev.createBranch')}
    </Button>
  );
  if (task.repoId || projects.length <= 1) return button;
  return (
    <Menu align="end" trigger={button}>
      <MenuLabel>{t('dev.chooseProject')}</MenuLabel>
      {projects.map((project) => (
        <MenuItem key={project.id} onSelect={() => void create(project.id)}>
          {project.owner}/{project.name}
        </MenuItem>
      ))}
    </Menu>
  );
}
