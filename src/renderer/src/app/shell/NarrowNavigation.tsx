import { useLocation } from 'react-router';
import { Navigation } from '@/features/sidebar';
import { useLayout } from '@/shared/layout';

const PLACES = ['home', 'inbox', 'tasks', 'automations', 'agents', 'reports'];

/**
 * The navigation of a narrow window, at the thumb. It is there in the places themselves: a
 * conversation or a form needs the room, and leads back with the arrow of the title bar.
 */
export function NarrowNavigation() {
  const sheet = useLayout((state) => state.sidebarSheet);
  const [, area = '', ...rest] = useLocation().pathname.split('/');
  if (sheet || rest.length > 0 || !PLACES.includes(area)) return null;
  return (
    <div className="flex shrink-0 justify-center bg-canvas px-3 pt-1.5 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
      <Navigation className="w-full max-w-md justify-between" />
    </div>
  );
}
