import { useTranslation } from 'react-i18next';
import { Button, Field, SegmentedControl, Select } from '@/design-system/primitives';
import { coreEntityId, usePagedQuery } from '@/services';
import { useProjects } from '@/services/code';
import type { McpDraft } from '../../lib/mcp';

interface OwnerProps {
  value: string;
  select: (id: string) => void;
}
function AgentScope({ value, select }: OwnerProps) {
  const { t } = useTranslation('integrations');
  const list = usePagedQuery('agents.list', {});
  if (list.status === 'error')
    return <Button onClick={() => void list.refetch()}>{t('common:actions.retry')}</Button>;
  if (list.status === 'unavailable') return <p>{t('common:coming_soon')}</p>;
  return (
    <>
      <Select
        aria-label={t('mcpManage.agent')}
        value={value}
        options={list.items.map((row) => ({ value: row.id, label: row.name }))}
        onValueChange={select}
        placeholder={t('mcpManage.agent')}
      />
      {list.hasMore && <Button onClick={() => void list.fetchNext()}>{t('mcpManage.more')}</Button>}
    </>
  );
}
function ProjectScope({ value, select }: OwnerProps) {
  const { t } = useTranslation('integrations');
  const { data, status, refetch } = useProjects();
  if (status === 'error')
    return <Button onClick={() => void refetch()}>{t('common:actions.retry')}</Button>;
  if (status === 'unavailable') return <p>{t('common:coming_soon')}</p>;
  if (data?.length === 0) return <p className="text-sm">{t('mcpPlace.noProjects')}</p>;
  return (
    <Select
      aria-label={t('mcpManage.project')}
      value={value}
      options={(data ?? []).map(({ id, name }) => ({
        value: coreEntityId('rep', id),
        label: name,
      }))}
      onValueChange={select}
      placeholder={t('mcpManage.project')}
    />
  );
}

interface Props {
  scope: McpDraft['scope'];
  onChange: (scope: McpDraft['scope']) => void;
}

/** Who may use a server: everybody here, one agent or one project. */
export function McpScope({ scope, onChange }: Props) {
  const { t } = useTranslation('integrations');
  return (
    <div className="flex flex-col gap-3">
      <Field label={t('mcpManage.scope')}>
        <SegmentedControl
          fullWidth
          value={scope.kind}
          aria-label={t('mcpManage.scope')}
          options={(['workspace', 'agent', 'project'] as const).map((value) => ({
            value,
            label: t('mcpManage.' + value),
          }))}
          onValueChange={(kind) => onChange(kind === 'workspace' ? { kind } : { kind, id: '' })}
        />
      </Field>
      {scope.kind === 'agent' && (
        <AgentScope value={scope.id} select={(id) => onChange({ kind: 'agent', id })} />
      )}
      {scope.kind === 'project' && (
        <ProjectScope value={scope.id} select={(id) => onChange({ kind: 'project', id })} />
      )}
    </div>
  );
}
