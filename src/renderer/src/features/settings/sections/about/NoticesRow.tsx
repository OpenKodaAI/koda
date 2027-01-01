import { useTranslation } from 'react-i18next';
import { Button } from '@/design-system/primitives';
import { useCommand, useDataLayer, useQuery } from '@/services';
import { SettingRow } from '../../components/SettingRow';

/** The channels of a package. Only a package carries the notices: a build of the source has none. */
const PACKAGED: readonly string[] = ['stable', 'beta'];

/** Opens the text on the computer of the Core, so a phone has no such row (L26 §5.10). */
export function NoticesRow() {
  const local = useDataLayer().target !== 'pwa';
  return local ? <Row /> : null;
}

function Row() {
  const { t } = useTranslation('settings');
  const { data } = useQuery('app.about', {});
  const reveal = useCommand('app.revealPath');
  if (!data || !('channel' in data) || !PACKAGED.includes(data.channel)) return null;
  return (
    <SettingRow id="notices">
      <Button
        loading={reveal.state === 'pending'}
        onClick={() => void reveal.run({ which: 'notices' })}
      >
        {t('actions.open')}
      </Button>
    </SettingRow>
  );
}
