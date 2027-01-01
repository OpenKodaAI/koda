import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  Button,
  Field,
  IconButton,
  Input,
  SegmentedControl,
  Switch,
} from '@/design-system/primitives';
import type { McpDraft, ArgRow } from '../../lib/mcp';
import { EnvVarRows } from '../EnvVarRows';
import { McpPlace } from './McpPlace';
import { McpSandbox } from './McpSandbox';
import { McpSecret } from './McpSecret';

interface Props {
  draft: McpDraft;
  set: (patch: Partial<McpDraft>) => void;
}
function Arguments({ draft: { args }, set }: Props) {
  const { t } = useTranslation('integrations');
  const update = (id: number, patch: Partial<ArgRow>) =>
    set({ args: args.map((row) => (row.id === id ? { ...row, ...patch } : row)) });
  return (
    <div className="flex flex-col gap-1.5">
      <p className="text-sm font-medium">{t('mcpDialog.args')}</p>
      <p className="text-xs text-fg-muted">{t('mcpManage.argHint')}</p>
      {args.map((row, index) => {
        const label = t('mcpManage.arg', { index: index + 1 });
        return (
          <div key={row.id} className="flex items-center gap-3">
            {row.secret ? (
              <McpSecret
                name={'args' + row.id}
                label={label}
                set={!!row.set}
                onReplace={() => update(row.id, { set: false })}
              />
            ) : (
              <Input
                value={row.text}
                aria-label={label}
                onChange={(e) => update(row.id, { text: e.target.value })}
                containerClassName="flex-1"
              />
            )}
            <Switch
              label={t('mcpManage.isSecret')}
              checked={row.secret}
              onCheckedChange={(secret) => update(row.id, { secret, text: '', set: false })}
            />
            <IconButton
              label={t('common:actions.remove')}
              onClick={() =>
                set({
                  args: args
                    .filter((r) => r.id !== row.id)
                    .map((r) => (r.id > row.id ? { ...r, set: false } : r)),
                })
              }
            >
              <X />
            </IconButton>
          </div>
        );
      })}
      <Button
        size="sm"
        variant="ghost"
        className="self-start"
        onClick={() =>
          set({ args: [...args, { id: (args.at(-1)?.id ?? -1) + 1, text: '', secret: false }] })
        }
      >
        {t('mcpManage.addArg')}
      </Button>
    </div>
  );
}

export function McpLaunch({ draft, set }: Props) {
  const { t } = useTranslation('integrations');
  const binary = draft.kind === 'binary';
  const docker = draft.kind === 'oci';
  return (
    <>
      <McpPlace draft={draft} set={set} />
      <Field label={t('mcpManage.launch')}>
        <SegmentedControl
          fullWidth
          aria-label={t('mcpManage.launch')}
          value={draft.kind}
          onValueChange={(kind) => set({ kind })}
          options={(['npm', 'pypi', 'oci', 'binary'] as const).map((value) => ({
            value,
            label: t('mcpManage.' + value),
          }))}
        />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label={t(binary ? 'mcpDialog.command' : 'mcpManage.package')}>
          <Input
            value={draft.command}
            spellCheck={false}
            onChange={(e) => set({ command: e.target.value })}
          />
        </Field>
        <Field label={t('mcpManage.cwd')}>
          <Input value={draft.cwd} onChange={(e) => set({ cwd: e.target.value })} />
        </Field>
        {!binary && (
          <>
            <Field label={t('mcpManage.version')}>
              <Input value={draft.version} onChange={(e) => set({ version: e.target.value })} />
            </Field>
            <Field label={t(docker ? 'mcpManage.digest' : 'mcpManage.bin')}>
              <Input
                value={docker ? draft.digest : draft.bin}
                onChange={(e) => set(docker ? { digest: e.target.value } : { bin: e.target.value })}
              />
            </Field>
          </>
        )}
      </div>
      <Arguments draft={draft} set={set} />
      <div className="flex flex-col gap-2">
        <span className="text-sm font-medium">{t('mcpDialog.env')}</span>
        <EnvVarRows rows={draft.env} onChange={(env) => set({ env })} />
        <p className="text-xs text-fg-muted">{t('mcpDialog.envHint')}</p>
      </div>
      <McpSandbox draft={draft} set={set} />
    </>
  );
}
