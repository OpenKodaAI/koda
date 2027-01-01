import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { SidebarSection } from '@/domain';
import { migrateSidebarV1, runCommand, type SidebarV1, type SidebarV2 } from '@/services';
import {
  isConversationKey,
  resolveLegacyConversation,
  setArchived,
  setMuted,
  setPinned,
  setRead,
  type ConversationFlags,
} from './conversation-flags';
import {
  moveItem,
  moveSection,
  placeMissing,
  type Placement,
  type SectionSort,
  type SidebarSectionState,
} from './sidebar-model';

type Flags = Record<string, true>;

interface SidebarState {
  /** User-ordered sections; `null` until seeded from the service. */
  sections: SidebarSectionState[] | null;
  /** Expanded project / worktree rows, by key. */
  expanded: Flags;
  /**
   * Row flags. A `conversation:` key's flag is the Core's (`conversations.*`, projected by
   * `applyConversationFlags`); other rows (repos) keep theirs on this device until L20 (M6).
   */
  pinned: Flags;
  muted: Flags;
  /** Read state per conversation id from the Core, overriding the legacy unread count. */
  readOverride: Record<string, 'read' | 'unread'>;
  archived: Flags;
  unreadOnly: boolean;

  seed: (sections: SidebarSection[]) => void;
  /** Puts rows no section holds into their built-in section (L30 §5.10). */
  place: (rows: Placement[]) => void;
  toggleSection: (id: string) => void;
  setSectionCollapsed: (id: string, collapsed: boolean) => void;
  collapseOthers: (id: string) => void;
  renameSection: (id: string, name: string) => void;
  addSection: (name: string) => string;
  deleteSection: (id: string) => void;
  setSort: (id: string, sort: SectionSort) => void;
  moveSection: (id: string, toIndex: number) => void;
  moveItem: (key: string, toSectionId: string, toIndex: number) => void;
  toggleExpanded: (key: string) => void;
  setExpanded: (key: string, expanded: boolean) => void;
  togglePinned: (key: string) => void;
  toggleMuted: (key: string) => void;
  setRead: (conversationId: string, read: boolean) => void;
  archive: (key: string) => void;
  unarchive: (key: string) => void;
  setUnreadOnly: (unreadOnly: boolean) => void;
  /** The Core's conversation flags replace the projected ones (L30 §5.9 row 24). */
  applyConversationFlags: (flags: ConversationFlags) => void;
}

const toggle = (flags: Flags, key: string): Flags => {
  const next = { ...flags };
  if (next[key]) delete next[key];
  else next[key] = true;
  return next;
};

/** The flags whose keys are not conversations (kept on this device). */
const localOnly = (flags: Flags): Flags =>
  Object.fromEntries(Object.entries(flags).filter(([key]) => !isConversationKey(key)));

let sectionSeq = 0;

const initial = {
  sections: null,
  expanded: {} as Flags,
  pinned: {} as Flags,
  muted: {} as Flags,
  readOverride: {},
  archived: {} as Flags,
  unreadOnly: false,
};

/**
 * Sidebar layout the user owns: section order, collapse and names, persisted in `koda.sidebar` v2
 * (L30 §5.9 row 24, §5.10). Conversation pins, mutes, archive and read state go to the Core.
 */
export const useSidebarStore = create<SidebarState>()(
  persist(
    (set, get) => {
      const update = (fn: (sections: SidebarSectionState[]) => SidebarSectionState[]) =>
        set((state) => (state.sections ? { sections: fn(state.sections) } : state));
      const patch = (id: string, change: Partial<SidebarSectionState>) =>
        update((sections) => sections.map((s) => (s.id === id ? { ...s, ...change } : s)));

      return {
        ...initial,
        seed: (sections) =>
          set((state) => (state.sections ? state : { sections: sections.map((s) => ({ ...s })) })),
        place: (rows) =>
          set((state) => {
            if (!state.sections) return state;
            const sections = placeMissing(state.sections, rows);
            return sections === state.sections ? state : { sections };
          }),
        toggleSection: (id) =>
          update((sections) =>
            sections.map((s) => (s.id === id ? { ...s, collapsed: !s.collapsed } : s)),
          ),
        setSectionCollapsed: (id, collapsed) => patch(id, { collapsed }),
        collapseOthers: (id) =>
          update((sections) => sections.map((s) => ({ ...s, collapsed: s.id !== id }))),
        renameSection: (id, name) => {
          const trimmed = name.trim();
          if (trimmed) patch(id, { name: trimmed });
        },
        addSection: (name) => {
          const id = `sec-custom-${Date.now().toString(36)}-${sectionSeq++}`;
          update((sections) => [
            ...sections,
            { id, name: name.trim(), kind: 'custom', collapsed: false, items: [] },
          ]);
          return id;
        },
        deleteSection: (id) =>
          update((sections) => sections.filter((s) => s.id !== id || s.kind !== 'custom')),
        setSort: (id, sort) => patch(id, { sort }),
        moveSection: (id, toIndex) => update((sections) => moveSection(sections, id, toIndex)),
        moveItem: (key, toSectionId, toIndex) =>
          update((sections) => moveItem(sections, key, toSectionId, toIndex)),
        toggleExpanded: (key) => set((state) => ({ expanded: toggle(state.expanded, key) })),
        setExpanded: (key, expanded) =>
          set((state) =>
            Boolean(state.expanded[key]) === expanded
              ? state
              : { expanded: toggle(state.expanded, key) },
          ),
        togglePinned: (key) =>
          isConversationKey(key)
            ? setPinned(key, !get().pinned[key])
            : set((state) => ({ pinned: toggle(state.pinned, key) })),
        toggleMuted: (key) =>
          isConversationKey(key)
            ? setMuted(key, !get().muted[key])
            : set((state) => ({ muted: toggle(state.muted, key) })),
        setRead: (conversationId, read) => setRead(conversationId, read),
        archive: (key) =>
          isConversationKey(key)
            ? setArchived(key, true)
            : set((state) => ({ archived: { ...state.archived, [key]: true } })),
        unarchive: (key) =>
          isConversationKey(key)
            ? setArchived(key, false)
            : set((state) => ({ archived: toggle(state.archived, key) })),
        setUnreadOnly: (unreadOnly) => set({ unreadOnly }),
        applyConversationFlags: (flags) =>
          set((state) => ({
            pinned: { ...localOnly(state.pinned), ...flags.pinned },
            muted: { ...localOnly(state.muted), ...flags.muted },
            archived: { ...localOnly(state.archived), ...flags.archived },
            readOverride: flags.readOverride,
          })),
      };
    },
    {
      name: 'koda.sidebar',
      version: 2,
      partialize: ({ sections, expanded, pinned, archived, unreadOnly }): SidebarV2 => ({
        sections,
        expanded,
        unreadOnly,
        repoFlags: { pinned: localOnly(pinned), archived: localOnly(archived) },
      }),
      // v1 kept the conversation flags here: they go to the Core once, then v2 is written.
      migrate: (persisted, version) =>
        version < 2
          ? migrateSidebarV1(persisted as SidebarV1, resolveLegacyConversation, (command) =>
              runCommand(command.path, command.input),
            )
          : (persisted as SidebarV2),
      merge: (persisted, current) => {
        const v2 = persisted as Partial<SidebarV2> | undefined;
        if (!v2) return current;
        return {
          ...current,
          sections: (v2.sections as SidebarSectionState[] | null | undefined) ?? current.sections,
          expanded: v2.expanded ?? current.expanded,
          unreadOnly: v2.unreadOnly ?? current.unreadOnly,
          pinned: { ...current.pinned, ...v2.repoFlags?.pinned },
          archived: { ...current.archived, ...v2.repoFlags?.archived },
        };
      },
    },
  ),
);

/** Back to the factory layout (tests and "reset sidebar"). */
export function resetSidebarStore() {
  useSidebarStore.setState({ ...initial });
}

/** Unread count after manual read/unread overrides. */
export function effectiveUnread(
  conversationId: string,
  unread: number,
  override: SidebarState['readOverride'],
): number {
  const manual = override[conversationId];
  if (manual === 'read') return 0;
  if (manual === 'unread') return Math.max(1, unread);
  return unread;
}
