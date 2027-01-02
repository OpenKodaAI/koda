import type { Migration } from './types';

/**
 * An item that is over leaves the inbox (L25 §4.1, ADR 0213): `settled_at` is when. Before this an
 * answered request became a read item, one for each request, and stayed for 30 days. Those go here.
 * What still waits comes back at the same boot, in words, when the inbox follows the approvals.
 *
 * One read item stays for each subject, as the inbox now keeps them. The integrity notice had one
 * item for each table and opened the top of the page; it is one item now and opens the review.
 */
export const inboxSettled: Migration = {
  id: '20270102000500_inbox_settled',
  sql: `
ALTER TABLE inbox_items ADD COLUMN settled_at INTEGER;
DELETE FROM inbox_items
  WHERE kind = 'decision' AND (approval_id IS NOT NULL OR resolved_option_id IS NOT NULL);
UPDATE inbox_items SET coalesce_key = 'integrity', body_key = 'inbox.integrity_review',
    href = '/settings/safety?show=integrity'
  WHERE id = (SELECT id FROM inbox_items
    WHERE coalesce_key GLOB 'integrity:*' AND read_at IS NULL ORDER BY at DESC, id DESC LIMIT 1);
DELETE FROM inbox_items WHERE coalesce_key GLOB 'integrity:*';
DELETE FROM inbox_items WHERE read_at IS NOT NULL AND coalesce_key IS NOT NULL AND EXISTS (
  SELECT 1 FROM inbox_items newer WHERE newer.coalesce_key = inbox_items.coalesce_key
    AND (newer.at > inbox_items.at OR (newer.at = inbox_items.at AND newer.id > inbox_items.id)));
CREATE INDEX inbox_items_settled_at ON inbox_items (settled_at) WHERE settled_at IS NOT NULL;
`,
};
