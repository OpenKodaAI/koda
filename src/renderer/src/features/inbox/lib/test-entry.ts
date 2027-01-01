import type { InboxEntry } from './inbox-view';

/** An unread item for a test. */
export const entry = (more: Partial<InboxEntry> = {}): InboxEntry => ({
  id: 'inb_01JM0CK0000000000000000001',
  kind: 'finished',
  title: 'Request',
  body: '',
  href: '/tasks/tsk_1',
  count: 1,
  at: '2026-12-10T10:00:00.000Z',
  read: false,
  waiting: false,
  ...more,
});
