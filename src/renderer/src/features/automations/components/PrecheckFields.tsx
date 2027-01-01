import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Field, Input } from '@/design-system/primitives';
import { ON_THIS_COMPUTER } from '@/services';
import type { AutomationDraft } from '../lib/draft';
import { SwitchRow } from './SwitchRow';

type PrecheckValue = Pick<AutomationDraft, 'precheck' | 'precheckCwd' | 'skipIfUnchanged'>;

export interface PrecheckFieldsProps {
  value: PrecheckValue;
  onChange: (patch: Partial<PrecheckValue>) => void;
}

/**
 * "Check before running" (L18 §5.9): a program that decides whether the run starts. Only the
 * person at this computer writes one; a device sees it and why it cannot change it.
 */
export function PrecheckFields({ value, onChange }: PrecheckFieldsProps) {
  const { t } = useTranslation('automations');
  const id = useId();
  const set = Boolean(value.precheck.trim());
  return (
    <>
      <Field
        label={t('form.precheck')}
        hint={ON_THIS_COMPUTER ? undefined : t('localOnly')}
        info={ON_THIS_COMPUTER ? t('form.precheckHint', { output: '{{precheck}}' }) : undefined}
        optional
        optionalLabel={t('common:optional')}
        htmlFor={`${id}-command`}
      >
        <Input
          id={`${id}-command`}
          value={value.precheck}
          disabled={!ON_THIS_COMPUTER}
          spellCheck={false}
          placeholder={'git -C ~/project diff --quiet'}
          className="font-mono"
          onChange={(event) => {
            const precheck = event.target.value;
            // Without a check there is nothing to compare, and the Core refuses the switch.
            onChange(precheck.trim() ? { precheck } : { precheck, skipIfUnchanged: false });
          }}
        />
      </Field>
      {set ? (
        <Field
          label={t('form.precheckCwd')}
          optional
          optionalLabel={t('common:optional')}
          htmlFor={`${id}-cwd`}
        >
          <Input
            id={`${id}-cwd`}
            value={value.precheckCwd}
            disabled={!ON_THIS_COMPUTER}
            spellCheck={false}
            className="font-mono"
            onChange={(event) => onChange({ precheckCwd: event.target.value })}
          />
        </Field>
      ) : null}
      {set ? (
        <SwitchRow
          label={t('form.skip')}
          hint={t('form.skipHint')}
          checked={value.skipIfUnchanged}
          onChange={(skipIfUnchanged) => onChange({ skipIfUnchanged })}
        />
      ) : null}
    </>
  );
}
