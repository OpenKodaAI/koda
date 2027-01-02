import { useState } from 'react';
import type { InboxEntry } from '../lib/inbox-view';

/**
 * The entry that the person picked. One that left the list meanwhile, because it was answered or
 * its subject is over, stays in the preview until they pick another: the next request never comes
 * under a pointer that is about to press.
 */
export function useSelectedEntry(
  rows: readonly InboxEntry[],
  selectedId: string | undefined,
): InboxEntry | undefined {
  const [kept, setKept] = useState<InboxEntry>();
  const listed = rows.find((item) => item.id === selectedId);
  if (listed && listed !== kept) setKept(listed);
  return listed ?? (kept?.id === selectedId ? kept : undefined);
}
