import { useTranslation } from 'react-i18next';
import { Select, type SelectOption } from '@/design-system/primitives';
import { useCommand } from '@/services';
import { SettingRow, type SettingRowProps } from '../components/SettingRow';
import { useSave } from '../lib/use-save';

interface SettingSelectProps extends Pick<SettingRowProps, 'id' | 'detail' | 'below'> {
  /** The key in the registry of the settings. */
  settingKey: string;
  value: string;
  options: SelectOption[];
  disabled?: boolean;
}

/** A row whose value is one of a list and is written at once. */
export function SettingSelect({
  settingKey,
  value,
  options,
  disabled,
  below,
  ...row
}: SettingSelectProps) {
  const { t } = useTranslation('settings');
  const save = useSave();
  const command = useCommand('settings.set', { failNotice: false });
  const change = async (next: string) => {
    if (await command.run({ key: settingKey, value: next })) save.saved(row.id);
  };
  return (
    <SettingRow
      {...row}
      below={
        command.state === 'error' ? (
          <p role="alert" className="text-sm text-danger">
            {t('voice.notSaved')}
          </p>
        ) : (
          below
        )
      }
    >
      <Select
        variant="plain"
        value={value}
        onValueChange={(next) => void change(next)}
        options={options}
        disabled={disabled ?? command.state === 'pending'}
        aria-label={t(`rows.${row.id}.label`)}
      />
    </SettingRow>
  );
}
