import { AtSign, CircleCheck, CircleX, Hand, type LucideIcon } from 'lucide-react';
import type { NotificationEvent } from './TestMenu';

/** What each notification is about. */
export const notificationIcons: Record<NotificationEvent, LucideIcon> = {
  needsYou: Hand,
  finished: CircleCheck,
  failed: CircleX,
  mentions: AtSign,
};
