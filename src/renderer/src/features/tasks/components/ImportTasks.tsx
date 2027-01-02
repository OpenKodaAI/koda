import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BrandIcon } from '@/design-system/brands';
import { Field, SearchInput, Select } from '@/design-system/primitives';
import { useIntegrationViews } from '@/services/integrations';
import { hasGit, useProjects } from '@/services/code';
import { ForgeIssues } from './ForgeIssues';
import { TrackerIssues } from './TrackerIssues';

export interface ImportTasksProps {
  onOpenTask: (taskId: string) => void;
}

type Place =
  | { id: string; kind: 'project'; repoId: string; label: string; brand: string }
  | {
      id: string;
      kind: 'tracker';
      source: 'linear' | 'jira';
      accountId: string;
      label: string;
      brand: string;
    };

/** Everywhere an issue can come from: the code projects and the connected trackers. */
function usePlaces(): Place[] {
  const { data: projects } = useProjects();
  const { data: integrations } = useIntegrationViews();
  return useMemo(() => {
    const forges = (projects ?? []).filter(hasGit).map((project): Place => ({
      id: `project:${project.id}`,
      kind: 'project',
      repoId: project.id,
      label: `${project.owner}/${project.name}`,
      brand: project.host,
    }));
    const trackers = (integrations ?? []).flatMap((item) => {
      const source = item.id === 'linear' || item.id === 'jira' ? item.id : undefined;
      if (!source) return [];
      return item.accounts
        .filter((account) => account.status === 'connected')
        .map((account): Place => ({
          id: `tracker:${account.id}`,
          kind: 'tracker',
          source,
          accountId: account.id,
          label: `${item.name} · ${account.name}`,
          brand: item.brand,
        }));
    });
    return [...forges, ...trackers];
  }, [projects, integrations]);
}

/** Brings an issue of a project or a tracker in as a task (L17 §5.10.2). It starts no run. */
export function ImportTasks({ onOpenTask }: ImportTasksProps) {
  const { t } = useTranslation('tasks');
  const places = usePlaces();
  const [picked, setPicked] = useState<string>();
  const [query, setQuery] = useState('');
  const place = places.find((item) => item.id === picked) ?? places[0];

  if (!place) return <p className="text-sm text-fg-muted">{t('import.nowhere')}</p>;
  return (
    <div className="flex flex-col gap-3">
      <Field label={t('import.from')}>
        <Select
          value={place.id}
          onValueChange={setPicked}
          options={places.map((item) => ({
            value: item.id,
            label: item.label,
            icon: <BrandIcon brand={item.brand} size={14} label={null} />,
          }))}
        />
      </Field>
      <SearchInput
        value={query}
        onValueChange={setQuery}
        aria-label={t('import.search')}
        placeholder={t(place.kind === 'project' ? 'import.forgeHint' : 'import.trackerHint')}
        clearLabel={t('common:actions.clear')}
      />
      {place.kind === 'project' ? (
        <ForgeIssues
          key={place.id}
          repoId={place.repoId}
          query={query.trim()}
          onOpenTask={onOpenTask}
        />
      ) : (
        <TrackerIssues
          key={place.id}
          source={place.source}
          accountId={place.accountId}
          query={query.trim()}
          onOpenTask={onOpenTask}
        />
      )}
    </div>
  );
}
