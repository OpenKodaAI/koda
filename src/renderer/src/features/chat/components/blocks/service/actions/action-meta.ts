import {
  Archive,
  Ban,
  Check,
  CircleCheck,
  Eye,
  MessageSquare,
  Reply,
  Rocket,
  RotateCw,
  Send,
  Share2,
  StickyNote,
  Trash2,
  Upload,
  X,
  type LucideIcon,
} from 'lucide-react';
import {
  SERVICE_CONFIRMED_ACTIONS,
  SERVICE_TEXT_ACTIONS,
  type ServiceAction,
} from '@/services/service-cards';

export type { ServiceAction };

export const actionIcons: Record<ServiceAction, LucideIcon> = {
  reply: Reply,
  send: Send,
  archive: Archive,
  comment: MessageSquare,
  note: StickyNote,
  complete: CircleCheck,
  resolve: CircleCheck,
  acknowledge: Eye,
  redeploy: Rocket,
  promote: Upload,
  restart: RotateCw,
  share: Share2,
  accept: Check,
  decline: X,
  cancel: Ban,
  delete: Trash2,
};

/** The person writes something first. */
export const needsText = (action: ServiceAction) => SERVICE_TEXT_ACTIONS.includes(action);
/** The person says yes first. */
export const needsConfirm = (action: ServiceAction) => SERVICE_CONFIRMED_ACTIONS.includes(action);

const ending: readonly ServiceAction[] = ['delete', 'cancel', 'decline'];
/** These take something away: never the button that stands out, and red in the question. */
export const isEnding = (action: ServiceAction) => ending.includes(action);

/** The one action that gets a button of its own: the first the service offers that ends nothing. */
export const primaryOf = (actions: readonly ServiceAction[]) =>
  actions.find((action) => !isEnding(action));
