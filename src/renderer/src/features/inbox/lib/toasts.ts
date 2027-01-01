import type { ToastOptions } from '@/design-system/primitives';
import type { InboxEntry, InboxKind } from './inbox-view';

/** The setting that covers each kind (L25 §5.8). A `notice` never leaves the inbox. */
const PREFERENCE: Record<Exclude<InboxKind, 'notice'>, string> = {
  decision: 'notifications.needsYou',
  review: 'notifications.needsYou',
  finished: 'notifications.finished',
  automation: 'notifications.finished',
  failed: 'notifications.failed',
  mention: 'notifications.mentions',
};

export const TOAST_TONE: Record<InboxKind, NonNullable<ToastOptions['tone']>> = {
  decision: 'warning',
  failed: 'danger',
  finished: 'success',
  automation: 'success',
  review: 'info',
  mention: 'info',
  notice: 'neutral',
};

/** One occurrence of an item: it changes when the Core folds another one into it (§5.5). */
export const occurrence = (item: Pick<InboxEntry, 'id' | 'at'>) => `${item.id} ${item.at}`;

const pathOf = (href: string) => href.split(/[?#]/)[0];

export interface ToastContext {
  /** The route this window shows. */
  path: string;
  settings: Readonly<Record<string, unknown>> | undefined;
}

/**
 * Whether the window announces an item, by the rules of the Core (L25 §5.10, `decide`): its kind is
 * switched on and its screen is not the one in view. The inbox itself shows every item.
 */
export function announces(item: InboxEntry, { path, settings }: ToastContext): boolean {
  if (item.kind === 'notice' || item.read) return false;
  if (path === '/inbox' || pathOf(item.href) === path) return false;
  return settings?.[PREFERENCE[item.kind]] !== false;
}
