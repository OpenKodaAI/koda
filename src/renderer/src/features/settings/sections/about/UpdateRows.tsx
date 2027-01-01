import { useTranslation } from 'react-i18next';
import { SegmentedControl, Switch } from '@/design-system/primitives';
import { UpdateActions, UpdateStatus, useUpdates } from '@/features/updates';
import { useDataLayer, useQuery } from '@/services';
import { SettingRow } from '../../components/SettingRow';
import { flattenSettings, writeSettings } from '../../lib/core-settings';

const CHANNELS = ['stable', 'beta'] as const;

/** The updater (L26 §5.10). A phone sees its state and changes nothing. */
export function UpdateRows({ version }: { version: string }) {
  const { t } = useTranslation('settings');
  const local = useDataLayer().target !== 'pwa';
  const update = useUpdates((store) => store.update);
  const { data } = useQuery('settings.all', {});
  const values = data && flattenSettings(data);
  const auto = values?.['updates.auto'];
  const channel = CHANNELS.find((name) => name === values?.['updates.channel']);
  const mode = update && update.state !== 'off' ? update.mode : undefined;
  const write = (key: string, value: boolean | string) =>
    void writeSettings({ [key]: value }).catch(() => undefined);
  return (
    <>
      <SettingRow id="checkUpdates" description={<UpdateStatus version={version} />}>
        {local ? <UpdateActions /> : null}
      </SettingRow>
      {mode === 'install' && typeof auto === 'boolean' ? (
        <SettingRow id="autoUpdates" htmlFor="autoUpdates">
          <Switch
            id="autoUpdates"
            checked={auto}
            disabled={!local}
            onCheckedChange={(on) => write('updates.auto', on)}
          />
        </SettingRow>
      ) : null}
      {mode !== undefined && channel && local ? (
        <SettingRow id="updateChannel">
          <SegmentedControl
            aria-label={t('rows.updateChannel.label')}
            value={channel}
            onValueChange={(next) => write('updates.channel', next)}
            options={CHANNELS.map((value) => ({ value, label: t(`about.channel.${value}`) }))}
          />
        </SettingRow>
      ) : null}
    </>
  );
}
