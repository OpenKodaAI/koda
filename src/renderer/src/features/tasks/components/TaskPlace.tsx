import { useTranslation } from 'react-i18next';
import { Field, Select } from '@/design-system/primitives';
import { LOCAL_HOST, useHere, useHosts } from '@/features/hosts';
import { coreEntityId } from '@/services';
import { useProjects } from '@/services/code';

const NONE = '-';

/** The project of a task as `tasks.create` takes it. */
export const taskProject = (picked: string) =>
  picked === '' ? {} : { repoId: coreEntityId('rep', picked) as `rep_${string}` };

export interface TaskPlaceProps {
  /** The project of the task; empty for none. */
  value: string;
  onChange: (projectId: string) => void;
}

/**
 * Where a task runs. A task has no host of its own: it runs where its project is (L17 §3.2), so the
 * choice is the project and each one says its host. Only shown when some project is on another host.
 */
export function TaskPlace({ value, onChange }: TaskPlaceProps) {
  const { t } = useTranslation('hosts');
  const here = useHere();
  const { hosts } = useHosts();
  const { data: projects } = useProjects();
  const hostOf = (id: string | undefined) =>
    hosts?.find((host) => host.id === id && host.id !== LOCAL_HOST)?.name;
  if (!projects?.some(({ hostId }) => hostOf(hostId))) return null;
  return (
    <Field label={t('runOn.project')} hint={t('runOn.byProject')}>
      <Select
        value={value || NONE}
        onValueChange={(id) => onChange(id === NONE ? '' : id)}
        options={[
          { value: NONE, label: t('runOn.noProject'), description: t('thisComputer', here) },
          ...projects.map((project) => ({
            value: project.id,
            label: `${project.owner}/${project.name}`,
            description: hostOf(project.hostId) ?? t('thisComputer', here),
          })),
        ]}
      />
    </Field>
  );
}
