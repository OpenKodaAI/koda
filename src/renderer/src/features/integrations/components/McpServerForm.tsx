import { useTranslation } from 'react-i18next';
import { Field, Fold, Input, SegmentedControl, Switch } from '@/design-system/primitives';
import { LOCAL_HOST } from '@/features/hosts';
import { isValidServerName, isValidUrl, type McpDraft } from '../lib/mcp';
import { EnvVarRows } from './EnvVarRows';
import { McpAdvanced } from './mcp/McpAdvanced';
import { McpLaunch, McpLaunchOptions } from './mcp/McpLaunch';
import { McpScope } from './mcp/McpScope';
import { McpSecret } from './mcp/McpSecret';

export interface McpServerFormProps {
  draft: McpDraft;
  onChange: (draft: McpDraft) => void;
}

/** Something behind the line is already chosen, so the line starts open. */
const chosen = (draft: McpDraft) =>
  draft.hostId !== LOCAL_HOST || draft.sandbox || !!draft.cwd || draft.scope.kind !== 'workspace';

/** The name and how to reach it, with its secrets; what few servers need is behind one line. */
export function McpServerForm({ draft, onChange }: McpServerFormProps) {
  const { t } = useTranslation('integrations');
  const set = (patch: Partial<McpDraft>) => onChange({ ...draft, ...patch });
  const local = draft.transport === 'stdio';
  return (
    <>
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
      <Field
        label={t('mcpDialog.name')}
        error={draft.name && !isValidServerName(draft.name) ? t('mcpDialog.nameError') : undefined}
      >
        <Input
          autoFocus={!draft.name}
          value={draft.name}
          placeholder="acme-db"
          spellCheck={false}
          onChange={(e) => set({ name: e.target.value })}
        />
      </Field>
      {local ? <McpLaunch draft={draft} set={set} /> : <McpRemote draft={draft} set={set} />}
      <Fold level={3} title={t('mcpAdvanced.title')} defaultOpen={chosen(draft)} className="gap-5">
        {local ? (
          <McpLaunchOptions draft={draft} set={set} />
        ) : (
          <Switch
            label={t('mcpManage.isSecret') + ' · ' + t('mcpDialog.url')}
            checked={draft.secretUrl}
            onCheckedChange={(secretUrl) => set({ secretUrl, url: '', urlSet: false })}
          />
        )}
        <McpScope scope={draft.scope} onChange={(scope) => set({ scope })} />
        <McpAdvanced draft={draft} set={set} />
      </Fold>
    </>
  );
}

interface PartProps {
  draft: McpDraft;
  set: (patch: Partial<McpDraft>) => void;
}

/** The address of a server somewhere else and how it is signed in to. */
function McpRemote({ draft, set }: PartProps) {
  const { t } = useTranslation('integrations');
  return (
    <>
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
      <Field label={t('mcpManage.auth')}>
        <SegmentedControl
          fullWidth
          aria-label={t('mcpManage.auth')}
          value={draft.authKind}
          options={(['none', 'oauth', 'headers'] as const).map((value) => ({
            value,
            label: t('mcpManage.' + value),
          }))}
          onValueChange={(authKind) => set({ authKind })}
        />
      </Field>
      {draft.authKind === 'headers' && (
        <EnvVarRows kind="headers" rows={draft.headers} onChange={(headers) => set({ headers })} />
      )}
    </>
  );
}
