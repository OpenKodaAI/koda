import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Field, Select } from '@/design-system/primitives';
import type { AutomationDraft, MissedPolicy } from '../lib/draft';

type MissedValue = Pick<AutomationDraft['schedule'], 'missed' | 'catchUpMax'>;

export interface MissedFieldsProps {
  value: MissedValue;
  onChange: (patch: Partial<MissedValue>) => void;
}

const POLICIES: MissedPolicy[] = ['run-once', 'catch-up', 'skip'];

/** What happens to the times that passed while this computer was off (L18 §5.2). */
export function MissedFields({ value, onChange }: MissedFieldsProps) {
  const { t } = useTranslation('automations');
  const id = useId();
  const counts = [...new Set([2, 3, 5, 10, value.catchUpMax])].sort((a, b) => a - b);
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <Field label={t('form.missed')} htmlFor={`${id}-missed`}>
        <Select
          id={`${id}-missed`}
          value={value.missed}
          onValueChange={(missed) => onChange({ missed: missed as MissedPolicy })}
          options={POLICIES.map((policy) => ({ value: policy, label: t(`missed.${policy}`) }))}
        />
      </Field>
      {value.missed === 'catch-up' ? (
        <Field label={t('form.catchUpMax')} htmlFor={`${id}-count`}>
          <Select
            id={`${id}-count`}
            value={String(value.catchUpMax)}
            onValueChange={(count) => onChange({ catchUpMax: Number(count) })}
            options={counts.map((count) => ({ value: String(count), label: String(count) }))}
          />
        </Field>
      ) : null}
    </div>
  );
}
