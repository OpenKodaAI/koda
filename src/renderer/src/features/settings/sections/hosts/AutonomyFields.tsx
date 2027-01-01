import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Checkbox, Field, Input } from '@/design-system/primitives';
import { useQuery, type HostDetailView } from '@/services';
import { autonomyLimits, type AutonomyDraft, type AutonomyField } from './autonomy-draft';
import { BootChoice } from './BootService';

export interface AutonomyFieldsProps {
  host: HostDetailView;
  draft: AutonomyDraft;
  errors: readonly AutonomyField[];
  /** The most that this host can get, in percent. */
  share: number;
  onChange: (patch: Partial<AutonomyDraft>) => void;
  /** The second statement, which only "never" needs. */
  orphanAsk: ReactNode;
}

/** How long, how much and who else: everything that is chosen with "Run on its own". */
export function AutonomyFields({
  host,
  draft,
  errors,
  share,
  onChange,
  orphanAsk,
}: AutonomyFieldsProps) {
  const { t } = useTranslation('hosts');
  const { name } = host;
  const remote = useQuery('remote.status', {});
  const relayless = remote.data !== undefined && !remote.data.relay;
  const tooMuch = share < autonomyLimits.envelope;
  const hint = (field: 'lease' | 'orphan' | 'envelope') =>
    field === 'envelope' && tooMuch
      ? `${t('autonomy.envelopeHint')} ${t('autonomy.envelopeLeft', { max: share })}`
      : t(`autonomy.${field}Hint`);
  const problem = (field: 'lease' | 'orphan' | 'envelope') =>
    field === 'envelope' && share === 0
      ? t('autonomy.envelopeNone')
      : t('autonomy.range', { max: field === 'envelope' ? share : autonomyLimits[field] });
  const number = (field: 'lease' | 'orphan' | 'envelope', off = false) => (
    <Field
      label={t(`autonomy.${field}`)}
      hint={hint(field)}
      error={errors.includes(field) ? problem(field) : undefined}
    >
      <Input
        inputMode="numeric"
        autoComplete="off"
        disabled={off}
        value={draft[field]}
        containerClassName="w-28"
        trailing={
          // The unit of a field that is off would be too faint to read.
          off ? undefined : (
            <span className="text-xs text-fg-muted">
              {field === 'envelope' ? '%' : t('autonomy.days')}
            </span>
          )
        }
        onChange={(event) => onChange({ [field]: event.target.value.trim() })}
      />
    </Field>
  );
  return (
    <>
      <div className="flex flex-col gap-2">
        {number('lease', draft.leaseOpen)}
        <Checkbox
          label={t('autonomy.leaseOpen')}
          checked={draft.leaseOpen}
          onCheckedChange={(on) => onChange({ leaseOpen: on === true })}
        />
      </div>
      <div className="flex flex-col gap-2">
        {number('orphan', draft.orphanNever)}
        <Checkbox
          label={t('autonomy.orphanNever')}
          checked={draft.orphanNever}
          onCheckedChange={(on) => onChange({ orphanNever: on === true })}
        />
        {draft.orphanNever ? (
          <p role="note" className="text-xs text-warning">
            {t('autonomy.orphan_risk', { name })}
          </p>
        ) : null}
        {orphanAsk}
      </div>
      {number('envelope')}
      <Field
        label={t('autonomy.webhookBase')}
        hint={t('autonomy.webhookBaseHint')}
        error={errors.includes('webhookBase') ? t('autonomy.webhookBaseInvalid') : undefined}
      >
        <Input
          autoComplete="off"
          spellCheck={false}
          placeholder="https://hooks.example.com"
          value={draft.webhookBase}
          onChange={(event) => onChange({ webhookBase: event.target.value })}
        />
      </Field>
      <BootChoice
        host={host}
        checked={draft.bootService}
        onChange={(bootService) => onChange({ bootService })}
      />
      <div className="flex flex-col gap-2">
        <Checkbox
          label={t('autonomy.devicePath')}
          description={t('autonomy.devicePathHint', { name })}
          checked={draft.devicePath}
          onCheckedChange={(on) => onChange({ devicePath: on === true })}
        />
        {draft.devicePath ? (
          <p role="note" className="text-xs text-warning">
            {t('autonomy.device_path_risk', { name })}
          </p>
        ) : null}
        {draft.devicePath && relayless ? (
          <p role="note" className="text-xs text-warning">
            {t('autonomy.noRelay')}
          </p>
        ) : null}
      </div>
    </>
  );
}
