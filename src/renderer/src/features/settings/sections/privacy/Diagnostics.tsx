import { useTranslation } from 'react-i18next';
import { Button } from '@/design-system/primitives';
import { useCommand } from '@/services';
import { LocalOnly } from '../../components/LocalOnly';
import { SettingGroup } from '../../components/SettingGroup';
import { SettingRow } from '../../components/SettingRow';
import { CrashReports } from './CrashReports';
import { ExportDiagnostics } from './ExportDiagnostics';

/** Settings › Privacy & data › Diagnostics (L26 §5.6, L29 §5.9). */
export function Diagnostics() {
  const { t } = useTranslation('settings');
  const reveal = useCommand('app.revealPath');
  return (
    <LocalOnly>
      <SettingGroup id="diagnostics" description={t('crash.nothingElse')}>
        <CrashReports />
        <ExportDiagnostics />
        <SettingRow id="crashFolder">
          <Button
            loading={reveal.state === 'pending'}
            onClick={() => void reveal.run({ which: 'crashes' })}
          >
            {t('actions.open')}
          </Button>
        </SettingRow>
      </SettingGroup>
    </LocalOnly>
  );
}
