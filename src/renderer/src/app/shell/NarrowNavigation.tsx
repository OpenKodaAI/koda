import { Ellipsis, MessagesSquare, Settings } from 'lucide-react';
import { motion } from 'motion/react';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router';
import { Drawer } from '@/design-system/primitives';
import { spring } from '@/design-system/tokens';
import {
  AccountButton,
  useDestinationName,
  useDestinations,
  type Destination,
} from '@/features/sidebar';
import { useLayout } from '@/shared/layout';
import { cn } from '@/shared/lib/cn';
import { useReducedMotion } from '@/shared/preferences';
import { isPlace } from './narrow-places';

/** What a person opens many times a day. The rest is one press further, under More. */
const FIRST: readonly Destination['id'][] = ['home', 'inbox', 'tasks'];

/**
 * The navigation of a narrow window, at the thumb: five places with their names. A conversation or
 * a form needs the room, and leads back with the arrow of the bar.
 */
export function NarrowNavigation() {
  const { t } = useTranslation('sidebar');
  const navigate = useNavigate();
  const { pathname, key } = useLocation();
  const sheet = useLayout((state) => state.sidebarSheet);
  const { setSidebarSheet } = useLayout.getState();
  const destinations = useDestinations();
  const nameOf = useDestinationName();
  // Open at one place only: what leads away from it closes it, wherever in it that was.
  const [moreAt, setMoreAt] = useState<string | null>(null);
  const more = moreAt === key;
  const setMore = (open: boolean) => setMoreAt(open ? key : null);
  // Without it, what the page has at its foot still stays clear of the line of the phone.
  if (!sheet && !isPlace(pathname))
    return <div className="h-[env(safe-area-inset-bottom)] shrink-0 bg-canvas" />;

  const go = (path: string) => {
    setMore(false);
    setSidebarSheet(false);
    if (path !== pathname) void navigate(path);
  };
  const first = destinations.filter(({ id }) => FIRST.includes(id));
  const rest = destinations.filter(({ id }) => !FIRST.includes(id));
  const at = (path: string) => !sheet && pathname === path;
  const place = (one: Destination) => (
    <Place
      key={one.id}
      name={nameOf(one)}
      label={t(one.id === 'inbox' ? 'destinations.inboxShort' : `destinations.${one.id}`)}
      icon={<one.icon strokeWidth={1.75} />}
      mark={one.count ? (one.tone ?? 'default') : undefined}
      active={at(one.path)}
      onPress={() => go(one.path)}
    />
  );
  const [home, ...others] = first;

  return (
    <div className="shrink-0 bg-canvas px-3 pt-1 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
      <nav
        aria-label={t('label')}
        className="mx-auto flex max-w-md items-stretch rounded-3xl bg-control p-1"
      >
        {home ? place(home) : null}
        <Place
          name={t('destinations.chats')}
          label={t('destinations.chats')}
          icon={<MessagesSquare strokeWidth={1.75} />}
          active={sheet}
          expanded={sheet}
          onPress={() => setSidebarSheet(!sheet)}
        />
        {others.map(place)}
        <Place
          name={t('destinations.more')}
          label={t('destinations.more')}
          icon={<Ellipsis strokeWidth={1.75} />}
          active={!sheet && rest.some(({ path }) => path === pathname)}
          expanded={more}
          onPress={() => setMore(true)}
        />
      </nav>
      <Drawer
        open={more}
        onOpenChange={setMore}
        title={t('destinations.more')}
        closeLabel={t('common:actions.close')}
        bodyClassName="px-3 pt-0"
      >
        <ul className="flex flex-col">
          {rest.map(({ id, path, icon: Icon }) => (
            <MoreRow
              key={id}
              icon={<Icon strokeWidth={1.75} />}
              label={t(`destinations.${id}`)}
              current={at(path)}
              onPress={() => go(path)}
            />
          ))}
          <MoreRow
            icon={<Settings strokeWidth={1.75} />}
            label={t('footer.settings')}
            current={false}
            onPress={() => go('/settings')}
          />
          <li className="mt-2 flex">
            <AccountButton className="h-13 rounded-2xl px-2.5" />
          </li>
        </ul>
      </Drawer>
    </div>
  );
}

interface PlaceProps {
  /** What a screen reader says, with the count. */
  name: string;
  label: string;
  icon: ReactNode;
  mark?: 'default' | 'warning' | undefined;
  active: boolean;
  expanded?: boolean;
  onPress: () => void;
}

function Place({ name, label, icon, mark, active, expanded, onPress }: PlaceProps) {
  const reduced = useReducedMotion();
  return (
    <button
      type="button"
      aria-label={name}
      aria-current={active && expanded === undefined ? 'page' : undefined}
      aria-expanded={expanded}
      onClick={onPress}
      className={cn(
        'relative flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-[1.25rem] py-1.5 outline-none',
        'transition-[color,transform] duration-(--duration-base) ease-press active:scale-95',
        'focus-visible:ring-2 focus-visible:ring-ring',
        active ? 'text-fg' : 'text-fg-muted',
      )}
    >
      {active ? (
        <motion.span
          layoutId="narrow-place"
          transition={reduced ? { duration: 0 } : spring.control}
          aria-hidden
          className="absolute inset-0 rounded-[1.25rem] bg-thumb light:shadow-sm"
        />
      ) : null}
      <span className="relative flex [&_svg]:size-5.5">
        {icon}
        {mark ? (
          <span
            aria-hidden
            className={cn(
              'absolute -top-0.5 -right-1 size-2 rounded-full',
              mark === 'warning' ? 'bg-warning-mark' : 'bg-ai',
            )}
          />
        ) : null}
      </span>
      <span aria-hidden className="relative max-w-full truncate px-0.5 text-3xs font-medium">
        {label}
      </span>
    </button>
  );
}

function MoreRow({
  icon,
  label,
  current,
  onPress,
}: {
  icon: ReactNode;
  label: string;
  current: boolean;
  onPress: () => void;
}) {
  return (
    <li>
      <button
        type="button"
        aria-current={current ? 'page' : undefined}
        onClick={onPress}
        className="flex h-13 w-full items-center gap-4 rounded-2xl px-3 text-left text-base font-medium text-fg outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring active:bg-active"
      >
        <span className="flex text-fg-muted [&_svg]:size-5">{icon}</span>
        {label}
      </button>
    </li>
  );
}
