import type { Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { Switch } from '@/design-system/primitives';

export interface SettingSwitchProps {
  /** Row id; the switch is named after the row's label. */
  rowId: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  /** For the focus that comes back from a dialog. */
  ref?: Ref<HTMLButtonElement>;
}

/** The switch control of a setting row. */
export function SettingSwitch({
  rowId,
  checked,
  onCheckedChange,
  disabled,
  ref,
}: SettingSwitchProps) {
  const { t } = useTranslation('settings');
  return (
    <Switch
      ref={ref}
      checked={checked}
      onCheckedChange={onCheckedChange}
      disabled={disabled}
      aria-label={t(`rows.${rowId}.label`)}
    />
  );
}
