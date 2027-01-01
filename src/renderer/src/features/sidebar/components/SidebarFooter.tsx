import { Settings } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { IconButton, Tooltip } from '@/design-system/primitives';
import { useSidebarNav } from '../hooks/use-sidebar-nav';
import { AccountButton } from './AccountButton';

/** Bottom of the expanded sidebar: the account, and the settings one press away. */
export function SidebarFooter() {
  const { t } = useTranslation('sidebar');
  const { go } = useSidebarNav();

  return (
    <div className="flex items-center gap-1 px-3 pt-1 pb-2">
      <AccountButton />
      <Tooltip content={t('footer.settings')} kbd={['mod', ',']} side="top">
        <IconButton label={t('footer.settings')} onClick={(event) => go('/settings', event)}>
          <Settings strokeWidth={1.75} />
        </IconButton>
      </Tooltip>
    </div>
  );
}
