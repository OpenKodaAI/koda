import { coreEntityId, getDataLayer, legacyEntityId, runCommand, type OutputOf } from '@/services';

type Flags = Record<string, true>;
type Page = OutputOf<'conversations.list'>;
type Row = Page['items'][number];

/** The conversation flags the Core owns (L30 §5.9 row 24), keyed the way the sidebar keys rows. */
export interface ConversationFlags {
  pinned: Flags;
  muted: Flags;
  archived: Flags;
  readOverride: Record<string, 'read' | 'unread'>;
}

/** The sidebar's first page of conversations, which `system.boot` seeds (L30 §5.8). */
export const CONVERSATIONS_INPUT = {};

const PREFIX = 'conversation:';

export function isConversationKey(key: string): boolean {
  return key.startsWith(PREFIX);
}

/** `conversation:<id>` → the Core id (the mock's contract id on the web target). */
export function conversationIdOf(key: string): string {
  return coreEntityId('cnv', key.slice(PREFIX.length));
}

/** Core rows as sidebar flags; the unread count becomes a read/unread override. */
export function projectFlags(rows: readonly Row[]): ConversationFlags {
  const flags: ConversationFlags = { pinned: {}, muted: {}, archived: {}, readOverride: {} };
  for (const row of rows) {
    const id = legacyEntityId(row.id);
    const key = `${PREFIX}${id}`;
    if (row.pinned) flags.pinned[key] = true;
    if (row.muted) flags.muted[key] = true;
    if (row.status === 'archived') flags.archived[key] = true;
    flags.readOverride[id] = row.unread === 0 ? 'read' : 'unread';
  }
  return flags;
}

type DataLayerHandle = ReturnType<typeof getDataLayer>;

/**
 * Keeps `apply` fed with the Core's conversation flags: a cache subscription on the boot-seeded
 * first page of `conversations.list`, refetched on `conversations` feed items.
 */
export function watchConversationFlags(
  apply: (flags: ConversationFlags) => void,
  layer: DataLayerHandle = getDataLayer(),
): () => void {
  const push = () => {
    const entry = layer.cache.entry('conversations.list', CONVERSATIONS_INPUT);
    const page = entry.data as Page | undefined;
    if (entry.status === 'ready' && page) apply(projectFlags(page.items));
  };
  const stop = layer.cache.subscribe('conversations.list', CONVERSATIONS_INPUT, push);
  push();
  return stop;
}

/** An optimistic patch of the sidebar page for one conversation. */
function patchRow(id: string, change: (row: Row) => Row) {
  return () => [
    {
      path: 'conversations.list' as const,
      input: CONVERSATIONS_INPUT,
      update: (previous: unknown) => {
        const page = previous as Page | undefined;
        if (!page) return previous;
        return { ...page, items: page.items.map((row) => (row.id === id ? change(row) : row)) };
      },
    },
  ];
}

/** Errors already toasted by the data layer (L30 §5.4); the patch rolled back. */
const settle = (promise: Promise<unknown>): void => void promise.catch(() => undefined);

export function setPinned(key: string, pinned: boolean): void {
  const id = conversationIdOf(key);
  settle(
    runCommand(
      'conversations.update',
      { id, pinned },
      { optimistic: patchRow(id, (row) => ({ ...row, pinned })) },
    ),
  );
}

export function setMuted(key: string, muted: boolean): void {
  const id = conversationIdOf(key);
  settle(
    runCommand(
      'conversations.update',
      { id, muted },
      { optimistic: patchRow(id, (row) => ({ ...row, muted })) },
    ),
  );
}

export function setArchived(key: string, archived: boolean): void {
  const id = conversationIdOf(key);
  const status = archived ? 'archived' : 'active';
  const optimistic = patchRow(id, (row) => ({ ...row, status }));
  settle(
    archived
      ? runCommand('conversations.archive', { id }, { optimistic })
      : runCommand('conversations.reopen', { id }, { optimistic }),
  );
}

export function setRead(conversationId: string, read: boolean): void {
  const id = coreEntityId('cnv', conversationId);
  const optimistic = patchRow(id, (row) => ({
    ...row,
    unread: read ? 0 : Math.max(1, row.unread),
  }));
  settle(
    read
      ? runCommand('conversations.markRead', { id }, { optimistic })
      : runCommand('conversations.markUnread', { id }, { optimistic }),
  );
}

/** The Core id `koda.sidebar` v1's conversation id maps to, if the Core can know it. */
export function resolveLegacyConversation(id: string): string | undefined {
  const core = coreEntityId('cnv', id);
  return core.startsWith('cnv_') ? core : undefined;
}
