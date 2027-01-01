import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { IconButton, Timestamp } from '@/design-system/primitives';
import { useCommand, useQuery } from '@/services';
import { SettingGroup } from '../components/SettingGroup';
import { GroupNotice } from './GroupNotice';

/**
 * The folders of this computer in which agents may work (L03 §5.13). Trust is given where a folder is
 * chosen, with its files named; here it is taken back. A project of a host keeps its trust with it.
 */
export function TrustedFoldersGroup() {
  const { t } = useTranslation('settings');
  const folders = useQuery('folders.list', {});
  const untrust = useCommand('folders.untrust');
  const rows = folders.data?.items ?? [];
  return (
    <SettingGroup id="trustedFolders" description={t('rows.trustedFolders.description')}>
      <GroupNotice query={folders}>
        {rows.length === 0 ? (
          <p className="py-4 text-sm text-fg-muted">{t('safety.folders.empty')}</p>
        ) : (
          <ul aria-label={t('groups.trustedFolders')} className="flex flex-col py-2">
            {rows.map(({ path, grantedAt }) => (
              <li key={path} className="flex min-h-control-md items-center gap-3">
                <span className="min-w-0 flex-1 font-mono text-xs break-all text-fg">{path}</span>
                <Timestamp date={grantedAt} className="text-xs" />
                <IconButton
                  size="sm"
                  label={t('safety.folders.remove', { path })}
                  disabled={untrust.state === 'pending'}
                  onClick={() => void untrust.run({ path })}
                >
                  <X strokeWidth={1.75} />
                </IconButton>
              </li>
            ))}
          </ul>
        )}
      </GroupNotice>
    </SettingGroup>
  );
}
