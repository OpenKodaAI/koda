import { useTranslation } from 'react-i18next';
import { Select } from '@/design-system/primitives';
import { ON_THIS_COMPUTER } from '@/services';
import { formatBytes } from '@/shared/lib/format';
import { NumberKeySetting } from '../../components/NumberKeySetting';
import { QueryNotice } from '../../components/QueryNotice';
import { SettingRow } from '../../components/SettingRow';
import { SettingSwitch } from '../../components/SettingSwitch';
import { useSettingValues } from '../../lib/use-setting-values';

const LIMIT = 'storage.workspaceLimitBytes';
const NONE = 'none';
const GB = 1024 ** 3;
const SIZES = [5, 10, 25, 50, 100, 250, 500].map((size) => size * GB);

/**
 * How much the workspace may hold, how long the usage of each request stays, and whether Koda may
 * read the public list of models (L26 §5.1). They change at this computer only (L26 §7).
 */
export function DataLimits() {
  const { t } = useTranslation('settings');
  const settings = useSettingValues();
  if (settings.query.status !== 'ready' || !settings.values)
    return <QueryNotice query={settings.query} />;
  const limit = settings.values[LIMIT];
  const network = settings.values['catalogue.networkRefresh'];
  const away = !ON_THIS_COMPUTER;
  // A limit that another client or a file set stays in the list as it is.
  const sizes =
    typeof limit === 'number' && !SIZES.includes(limit)
      ? [...SIZES, limit].sort((a, b) => a - b)
      : SIZES;
  const unknown = <span className="text-xs text-fg-muted">{t('query.unavailable')}</span>;
  return (
    <>
      <SettingRow id="workspaceLimit">
        {limit === null || typeof limit === 'number' ? (
          <Select
            size="md"
            className="w-36"
            disabled={away}
            value={limit === null ? NONE : String(limit)}
            onValueChange={(next) =>
              void settings.write('workspaceLimit', LIMIT, next === NONE ? null : Number(next))
            }
            options={[
              { value: NONE, label: t('options.noLimit') },
              ...sizes.map((size) => ({ value: String(size), label: formatBytes(size) })),
            ]}
            aria-label={t('rows.workspaceLimit.label')}
          />
        ) : (
          unknown
        )}
      </SettingRow>
      <NumberKeySetting
        row={{
          id: 'usageRetentionDays',
          key: 'usage.retentionDays',
          min: 90,
          max: 3_650,
          unit: 'days',
        }}
        settings={settings}
        disabled={away}
      />
      <SettingRow id="catalogueNetwork">
        {typeof network === 'boolean' ? (
          <SettingSwitch
            rowId="catalogueNetwork"
            checked={network}
            disabled={away}
            onCheckedChange={(next) =>
              void settings.write('catalogueNetwork', 'catalogue.networkRefresh', next)
            }
          />
        ) : (
          unknown
        )}
      </SettingRow>
    </>
  );
}
