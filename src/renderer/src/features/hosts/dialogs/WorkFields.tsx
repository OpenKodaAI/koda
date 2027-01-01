import { useTranslation } from 'react-i18next';
import { Checkbox, Field, Input, RadioGroup } from '@/design-system/primitives';
import type { HostDetailView } from '@/services';
import { HostFolderField } from '../components/HostFolderField';
import { MAX_CONCURRENCY } from '../lib/draft';
import { EnvFields } from './EnvFields';
import type { FieldsProps } from './SignInFields';

/** What applies to the work on this host. */
export function WorkFields({
  draft,
  errors,
  host,
  onChange,
}: Omit<FieldsProps, 'stored'> & { host: HostDetailView | undefined }) {
  const { t } = useTranslation('hosts');
  return (
    <div className="flex flex-col gap-3">
      <HostFolderField
        label={t('form.defaultDir')}
        hint={t(host?.status === 'online' ? 'form.defaultDirHint' : 'form.defaultDirOffline')}
        error={errors.includes('defaultDir') ? t('invalid.defaultDir') : undefined}
        placeholder="~/projects"
        value={draft.defaultDir}
        onValueChange={(defaultDir) => onChange({ defaultDir })}
        host={host}
      />
      <Field
        label={t('form.concurrency')}
        hint={t('form.concurrencyHint', { max: MAX_CONCURRENCY })}
        error={
          errors.includes('concurrency')
            ? t('invalid.concurrency', { max: MAX_CONCURRENCY })
            : undefined
        }
      >
        <Input
          inputMode="numeric"
          autoComplete="off"
          value={draft.concurrency}
          onChange={(event) => onChange({ concurrency: event.target.value.trim() })}
        />
      </Field>
      <EnvFields
        rows={draft.env}
        invalid={errors.includes('env')}
        onChange={(env) => onChange({ env })}
      />
      <Checkbox
        label={t('form.keepConnected')}
        description={t('form.keepConnectedHint')}
        checked={draft.keepConnected}
        onCheckedChange={(checked) => onChange({ keepConnected: checked === true })}
      />
      <Checkbox
        label={t('form.agentForwarding')}
        description={t('form.agentForwardingHint')}
        checked={draft.agentForwarding}
        onCheckedChange={(checked) => onChange({ agentForwarding: checked === true })}
      />
      <div className="flex flex-col gap-1.5">
        <span className="text-sm font-medium text-fg">{t('form.mode')}</span>
        <RadioGroup
          aria-label={t('form.mode')}
          value={draft.mode}
          onValueChange={(mode) => onChange({ mode })}
          options={(['agentless', 'remote-core'] as const).map((value) => ({
            value,
            label: t(`mode.${value}`),
            description: t(`mode.${value}Hint`),
          }))}
        />
        {host?.mode === 'remote-core' && draft.mode === 'agentless' ? (
          <p role="status" className="text-xs text-warning">
            {t('mode.leaves')}
          </p>
        ) : null}
      </div>
    </div>
  );
}
