import { useTranslation } from 'react-i18next';
import { Button, Field, Input, SegmentedControl, Select, Switch } from '@/design-system/primitives';
import { coreEntityId, usePagedQuery } from '@/services';
import { useProjects } from '@/services/code';
import { isValidServerName, isValidUrl, type McpDraft } from '../lib/mcp';
import { EnvVarRows } from './EnvVarRows';
import { McpAdvanced } from './mcp/McpAdvanced';
import { McpLaunch } from './mcp/McpLaunch';
import { McpSecret } from './mcp/McpSecret';

export interface McpServerFormProps {
  draft: McpDraft;
  onChange: (draft: McpDraft) => void;
}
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
export function McpServerForm({ draft, onChange }: McpServerFormProps) {
  const { t } = useTranslation('integrations');
  const set = (patch: Partial<McpDraft>) => onChange({ ...draft, ...patch });
  const { scope } = draft;
  return (
    <>
      <Field
        label={t('mcpDialog.name')}
        error={draft.name && !isValidServerName(draft.name) ? t('mcpDialog.nameError') : undefined}
      >
        <Input
          autoFocus
          value={draft.name}
          placeholder="acme-db"
          spellCheck={false}
          onChange={(e) => set({ name: e.target.value })}
        />
      </Field>
      <SegmentedControl
        fullWidth
        value={scope.kind}
        aria-label={t('mcpManage.scope')}
        options={(['workspace', 'agent', 'project'] as const).map((value) => ({
          value,
          label: t('mcpManage.' + value),
        }))}
        onValueChange={(kind) => set({ scope: kind === 'workspace' ? { kind } : { kind, id: '' } })}
      />
      {scope.kind === 'agent' && (
        <AgentScope value={scope.id} select={(id) => set({ scope: { kind: 'agent', id } })} />
      )}
      {scope.kind === 'project' && (
        <ProjectScope value={scope.id} select={(id) => set({ scope: { kind: 'project', id } })} />
      )}
      <SegmentedControl
        fullWidth
        aria-label={t('mcpDialog.transport')}
        value={draft.transport}
        options={(['stdio', 'http'] as const).map((value) => ({
          value,
          label: t('mcpDialog.' + value),
        }))}
        onValueChange={(transport) => set({ transport })}
      />
      {draft.transport === 'stdio' ? (
        <McpLaunch draft={draft} set={set} />
      ) : (
        <>
          <Switch
            label={t('mcpManage.isSecret') + ' · ' + t('mcpDialog.url')}
            checked={draft.secretUrl}
            onCheckedChange={(secretUrl) => set({ secretUrl, url: '', urlSet: false })}
          />
          {draft.secretUrl ? (
            <McpSecret
              name="url"
              set={draft.urlSet}
              onReplace={() => set({ urlSet: false })}
              label={t('mcpDialog.url')}
            />
          ) : (
            <Field
              label={t('mcpDialog.url')}
              error={draft.url && !isValidUrl(draft.url) ? t('mcpDialog.urlError') : undefined}
            >
              <Input
                spellCheck={false}
                placeholder="https://mcp.acme.dev/v1"
                value={draft.url}
                onChange={(e) => set({ url: e.target.value })}
              />
            </Field>
          )}
          <SegmentedControl
            aria-label={t('mcpManage.auth')}
            value={draft.authKind}
            options={(['none', 'oauth', 'headers'] as const).map((value) => ({
              value,
              label: t('mcpManage.' + value),
            }))}
            onValueChange={(authKind) => set({ authKind })}
          />
          {draft.authKind === 'headers' && (
            <EnvVarRows
              kind="headers"
              rows={draft.headers}
              onChange={(headers) => set({ headers })}
            />
          )}
        </>
      )}
      <McpAdvanced draft={draft} set={set} />
    </>
  );
}
