import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Field, Input, Select } from '@/design-system/primitives';
import { ON_THIS_COMPUTER, type AutomationWebhook, type HookScheme } from '@/services';
import type { AutomationDetail } from '../data/use-automations';
import type { AutomationDraft } from '../lib/draft';
import { CopyField } from './CopyField';
import { PayloadRequestSwitch } from './PayloadRequestSwitch';
import { SenderSecret } from './SenderSecret';
import { TestDelivery } from './TestDelivery';
import { WebhookSecret } from './WebhookSecret';

type WebhookDraft = AutomationDraft['webhook'];

export interface WebhookFieldsProps {
  value: WebhookDraft;
  /** The saved automation. A new one has no address yet. */
  automation: Pick<AutomationDetail, 'id' | 'webhook'> | undefined;
  onChange: (webhook: WebhookDraft) => void;
}

const SCHEMES: HookScheme[] = ['koda', 'standard', 'github'];

/** The address with who can reach it, the signature, the filter and the test (L18 §5.4–§5.6). */
export function WebhookFields({ value, automation, onChange }: WebhookFieldsProps) {
  const { t } = useTranslation('automations');
  const id = useId();
  const webhook = automation?.webhook;
  return (
    <>
      {automation && webhook ? (
        <>
          <Address id={`${id}-url`} webhook={webhook} />
          <Field
            label={t('form.secret')}
            htmlFor={`${id}-secret`}
            hint={ON_THIS_COMPUTER ? t('form.secretHint') : undefined}
          >
            {ON_THIS_COMPUTER ? (
              <WebhookSecret automationId={automation.id} id={`${id}-secret`} />
            ) : (
              <p className="text-xs text-fg-muted">{t('localOnly')}</p>
            )}
          </Field>
        </>
      ) : (
        <p className="text-sm text-fg-muted">{t('form.webhookAfterSave')}</p>
      )}
      <Field
        label={t('form.scheme')}
        htmlFor={`${id}-scheme`}
        hint={t(`scheme.${value.scheme}Hint`)}
      >
        <Select
          id={`${id}-scheme`}
          value={value.scheme}
          onValueChange={(scheme) => onChange({ ...value, scheme: scheme as HookScheme })}
          options={SCHEMES.map((scheme) => ({ value: scheme, label: t(`scheme.${scheme}`) }))}
        />
      </Field>
      {automation && webhook && ON_THIS_COMPUTER ? (
        <SenderSecret automationId={automation.id} scheme={value.scheme} />
      ) : null}
      <Field
        label={t('form.filter')}
        hint={t('form.filterHint')}
        optional
        optionalLabel={t('common:optional')}
        htmlFor={`${id}-filter`}
      >
        <Input
          id={`${id}-filter`}
          value={value.filter}
          onChange={(event) => onChange({ ...value, filter: event.target.value })}
          placeholder={t('form.webhookFilterPlaceholder')}
          className="font-mono"
        />
      </Field>
      <PayloadRequestSwitch
        kind="webhook"
        checked={value.payloadIsRequest}
        onChange={(payloadIsRequest) => onChange({ ...value, payloadIsRequest })}
      />
      {automation && webhook && ON_THIS_COMPUTER ? <TestDelivery id={automation.id} /> : null}
    </>
  );
}

function Address({ id, webhook }: { id: string; webhook: AutomationWebhook }) {
  const { t } = useTranslation('automations');
  return (
    <CopyField
      id={id}
      label={t('form.url')}
      value={webhook.url}
      hint={`${t(`reach.${webhook.reachability}`)} ${t('form.webhookHint', { payload: '{{event}}' })}`}
    />
  );
}
