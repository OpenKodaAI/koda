/** `koda.sidebar` v1 as `sidebar-store.ts` persisted it (flags keyed by row key). */
export interface SidebarV1 {
  sections?: unknown;
  expanded?: Record<string, true>;
  pinned?: Record<string, true>;
  muted?: Record<string, true>;
  /** Keyed by conversation id. */
  readOverride?: Record<string, 'read' | 'unread'>;
  archived?: Record<string, true>;
  unreadOnly?: boolean;
}

/** v2: the conversation flags live in the Core; repo flags stay local until L20 (M6). */
export interface SidebarV2 {
  sections: unknown;
  expanded: Record<string, true>;
  unreadOnly: boolean;
  repoFlags: { pinned: Record<string, true>; archived: Record<string, true> };
}

/** The commands the migration sends (a subset of `runCommand`'s paths). */
export type SidebarCommand =
  | { path: 'conversations.update'; input: { id: string; pinned: true } }
  | { path: 'conversations.update'; input: { id: string; muted: true } }
  | { path: 'conversations.archive'; input: { id: string } }
  | { path: 'conversations.markRead'; input: { id: string } }
  | { path: 'conversations.markUnread'; input: { id: string } };

const CONVERSATION = 'conversation:';
const REPO = 'repo:';

function flagged(flags: Record<string, true> | undefined, prefix: string): string[] {
  return Object.keys(flags ?? {})
    .filter((key) => key.startsWith(prefix))
    .map((key) => key.slice(prefix.length));
}

function onlyPrefix(flags: Record<string, true> | undefined, prefix: string): Record<string, true> {
  return Object.fromEntries(flagged(flags, prefix).map((id) => [`${prefix}${id}`, true as const]));
}

/** The commands `v1` implies, for conversations `resolve` knows (L30 §5.10). */
export function sidebarV1Commands(
  v1: SidebarV1,
  resolve: (conversationId: string) => string | undefined,
): SidebarCommand[] {
  const commands: SidebarCommand[] = [];
  const each = (ids: string[], make: (id: string) => SidebarCommand) => {
    for (const legacyId of ids) {
      const id = resolve(legacyId);
      if (id !== undefined) commands.push(make(id));
    }
  };
  each(flagged(v1.pinned, CONVERSATION), (id) => ({
    path: 'conversations.update',
    input: { id, pinned: true },
  }));
  each(flagged(v1.muted, CONVERSATION), (id) => ({
    path: 'conversations.update',
    input: { id, muted: true },
  }));
  each(flagged(v1.archived, CONVERSATION), (id) => ({
    path: 'conversations.archive',
    input: { id },
  }));
  for (const [legacyId, override] of Object.entries(v1.readOverride ?? {})) {
    const id = resolve(legacyId);
    if (id === undefined) continue;
    commands.push({
      path: override === 'read' ? 'conversations.markRead' : 'conversations.markUnread',
      input: { id },
    });
  }
  return commands;
}

/** v1 → v2 without the conversation flags; sections, `expanded` and `unreadOnly` are kept. */
export function sidebarV2(v1: SidebarV1): SidebarV2 {
  return {
    sections: v1.sections ?? null,
    expanded: { ...(v1.expanded ?? {}) },
    unreadOnly: v1.unreadOnly ?? false,
    repoFlags: { pinned: onlyPrefix(v1.pinned, REPO), archived: onlyPrefix(v1.archived, REPO) },
  };
}

/**
 * Migrates `koda.sidebar` v1 (L30 §5.10): sends each implied command once (a failed one is
 * dropped: the flag is cosmetic), then returns v2, which the caller writes whatever happened. R2
 * calls it from the sidebar store's `persist` `migrate` once the store stops persisting the flags.
 */
export async function migrateSidebarV1(
  v1: SidebarV1,
  resolve: (conversationId: string) => string | undefined,
  run: (command: SidebarCommand) => Promise<unknown>,
): Promise<SidebarV2> {
  await Promise.all(
    sidebarV1Commands(v1, resolve).map((command) => run(command).catch(() => undefined)),
  );
  return sidebarV2(v1);
}
