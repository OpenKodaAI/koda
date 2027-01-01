import { BellRing, Volume2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button, Menu, MenuItem, MenuSeparator } from '@/design-system/primitives';
import { useCommand } from '@/services';
import { playChime } from '../lib/chime';
import { notificationIcons } from './icons';

export type NotificationEvent = 'needsYou' | 'finished' | 'failed' | 'mentions';

/**
 * "Test" asks the Core for a real notification of the system (`notifications.test`), so the
 * person sees what they will get. Without a desktop shell the answer says so.
 */
export function useNotificationPreview() {
  const { t } = useTranslation('settings');
  const { run, state, error } = useCommand('notifications.test');
  const text =
    state === 'error'
      ? error?.code === 'core.no_host'
        ? t('preview.noSystem')
        : t('preview.failed')
      : state === 'saved'
        ? t('preview.sent')
        : undefined;
  return {
    pending: state === 'pending',
    send: (kind: NotificationEvent) => void run({ kind }),
    /** The last answer, for everybody to hear. */
    answer: (
      <p role="status" className="px-1 text-xs text-fg-muted empty:hidden">
        {text}
      </p>
    ),
  };
}

export interface TestMenuProps {
  events: readonly NotificationEvent[];
  disabled?: boolean;
  onSend: (event: NotificationEvent) => void;
}

/** One button for the group: which notification to try, or the sound (R5812). */
export function TestMenu({ events, disabled, onSend }: TestMenuProps) {
  const { t } = useTranslation('settings');
  return (
    <Menu
      align="end"
      trigger={
        <Button
          size="sm"
          variant="ghost"
          disabled={disabled}
          icon={<BellRing strokeWidth={1.75} />}
        >
          {t('actions.preview')}
        </Button>
      }
    >
      {events.map((event) => {
        const Icon = notificationIcons[event];
        return (
          <MenuItem key={event} icon={<Icon strokeWidth={1.75} />} onSelect={() => onSend(event)}>
            {t(`rows.${event}.label`)}
          </MenuItem>
        );
      })}
      <MenuSeparator />
      <MenuItem icon={<Volume2 strokeWidth={1.75} />} onSelect={playChime}>
        {t('actions.previewSound')}
      </MenuItem>
    </Menu>
  );
}
