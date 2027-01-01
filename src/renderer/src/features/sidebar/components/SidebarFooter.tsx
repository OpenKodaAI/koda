import { Settings } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Avatar, IconButton, Tooltip } from '@/design-system/primitives';
import { useSidebarNav } from '../hooks/use-sidebar-nav';
import { useSidebarProfile } from '../hooks/use-sidebar-profile';
import { UserMenu } from './UserMenu';

/** Bottom of the expanded sidebar: the account, and the settings one press away. */
export function SidebarFooter() {
  const { t } = useTranslation('sidebar');
  const { user, photo } = useSidebarProfile();
  const { go } = useSidebarNav();

  return (
    <div className="flex items-center gap-1 px-3 pt-1 pb-2">
      <UserMenu
        email={user?.email ?? null}
        trigger={
          <button
            type="button"
            className="flex h-9 min-w-0 flex-1 items-center gap-2.5 rounded-full pr-3 pl-1.5 text-left transition-colors duration-(--duration-fast) outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-hover"
          >
            <span className="sr-only">{t('footer.account')}</span>
            <Avatar key={photo} src={photo} name={user?.name ?? ' '} size="md" hue={300} />
            <span className="min-w-0 flex-1 truncate text-sm font-medium text-fg">
              {user?.name}
            </span>
          </button>
        }
      />
      <Tooltip content={t('footer.settings')} kbd={['mod', ',']} side="top">
        <IconButton label={t('footer.settings')} onClick={(event) => go('/settings', event)}>
          <Settings strokeWidth={1.75} />
        </IconButton>
      </Tooltip>
    </div>
  );
}
