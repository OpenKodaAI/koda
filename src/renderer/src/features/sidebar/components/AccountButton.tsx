import { useTranslation } from 'react-i18next';
import { Avatar } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { useSidebarProfile } from '../hooks/use-sidebar-profile';
import { UserMenu } from './UserMenu';

/** The person, and the menu of what belongs to them: theme, language, and on a phone to sign out. */
export function AccountButton({ className }: { className?: string }) {
  const { t } = useTranslation('sidebar');
  const { user, photo } = useSidebarProfile();
  return (
    <UserMenu
      email={user?.email ?? null}
      trigger={
        <button
          type="button"
          className={cn(
            'flex h-9 min-w-0 flex-1 items-center gap-2.5 rounded-full pr-3 pl-1.5 text-left transition-colors duration-(--duration-fast) outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-hover',
            className,
          )}
        >
          <span className="sr-only">{t('footer.account')}</span>
          <Avatar key={photo} src={photo} name={user?.name ?? ' '} size="md" hue={300} />
          <span className="min-w-0 flex-1 truncate text-sm font-medium text-fg">{user?.name}</span>
        </button>
      }
    />
  );
}
