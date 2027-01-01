import { FolderGit2, Plus } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { Mascot } from '@/design-system/mascots';
import { Button, EmptyState, Page, PageHeader } from '@/design-system/primitives';
import { useProjects } from '@/services/code';
import { usePageTab } from '@/shared/layout';
import { CodeQueryState } from '../shared/CodeQueryState';
import { ProjectCard } from './ProjectCard';
import { AddProjectDialog } from './AddProjectDialog';

/** Cards that ask the service for pull requests and runs; the rest show what Git already knows. */
const LIVE = 12;
const tabs = ['pulls', 'issues', 'pipelines', 'terminal'];

export function ProjectsPage() {
  const { t } = useTranslation('code');
  const [params] = useSearchParams();
  const [open, setOpen] = useState(false);
  const projects = useProjects();
  const tab = params.get('view') ?? '';
  const suffix = tabs.includes(tab) ? '/' + tab : '';
  const icon = <FolderGit2 strokeWidth={1.75} />;
  usePageTab({ title: t('projects.title'), icon });
  const add = (
    <Button variant="primary" icon={<Plus strokeWidth={1.75} />} onClick={() => setOpen(true)}>
      {t('projects.add')}
    </Button>
  );
  return (
    <Page>
      <PageHeader
        title={t('projects.title')}
        icon={icon}
        actions={projects.data?.length === 0 ? null : add}
      />
      <div className="min-h-0 flex-1 overflow-auto p-6 max-md:p-4">
        <CodeQueryState query={projects} />
        {projects.data?.length === 0 ? (
          <EmptyState
            className="h-full"
            icon={
              <Mascot
                spec={{ seed: 'no-project', shape: 'bean', hue: 'sky', accessory: 'none' }}
                size="xl"
              />
            }
            title={t('projects.empty')}
            action={add}
          />
        ) : null}
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,320px),1fr))] gap-3">
          {projects.data?.map((repo, index) => (
            <li key={repo.id}>
              <ProjectCard repo={repo} to={`/code/${repo.id}${suffix}`} live={index < LIVE} />
            </li>
          ))}
        </ul>
      </div>
      {open && <AddProjectDialog onClose={() => setOpen(false)} />}
    </Page>
  );
}
