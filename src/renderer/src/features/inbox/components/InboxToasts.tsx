import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router';
import { toast } from '@/design-system/primitives';
import { useQuery } from '@/services';
import { toEntry } from '../lib/inbox-view';
import { announces, occurrence, TOAST_TONE } from '../lib/toasts';

/**
 * While the window is in use, a new inbox item is a toast here instead of a notification of the
 * system (L25 §5.10). Items that were there when the window opened are not announced.
 */
export function InboxToasts() {
  const { t } = useTranslation('inbox');
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { data: latest } = useQuery('inbox.latest', { count: 10 });
  const { data: settings } = useQuery('settings.all', {});
  const seen = useRef<Set<string>>(undefined);

  useEffect(() => {
    if (!latest || !settings) return;
    const items = latest.map(toEntry);
    const known = seen.current;
    seen.current = new Set([...(known ?? []), ...items.map(occurrence)]);
    if (!known || !document.hasFocus()) return;
    const context = { path: pathname, settings: settings.workspace };
    // The oldest first, so the newest ends on top of the stack.
    for (const item of items.reverse()) {
      if (known.has(occurrence(item)) || !announces(item, context)) continue;
      toast({
        id: `inbox.${item.id}`,
        title: item.title,
        ...(item.body ? { description: item.body } : {}),
        tone: TOAST_TONE[item.kind],
        action: { label: t('common:actions.open'), onClick: () => void navigate(item.href) },
      });
    }
  }, [latest, settings, pathname, navigate, t]);
  return null;
}
