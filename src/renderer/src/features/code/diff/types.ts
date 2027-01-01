import type { ReactNode } from 'react';

/** A line a review note can be attached to. */
export interface NoteTarget {
  hunk: number;
  side: 'old' | 'new';
  line: number;
}

/** What the unified and split bodies need to support inline notes. */
export interface DiffInteraction {
  canNote: boolean;
  composer: NoteTarget | null;
  openComposer: (target: NoteTarget) => void;
  /** Notes and threads anchored to a line, or null. */
  renderNotes?: (side: 'old' | 'new', line: number) => ReactNode;
  renderComposer: (target: NoteTarget) => ReactNode;
}

export const sameTarget = (a: NoteTarget | null, b: NoteTarget) =>
  !!a && a.hunk === b.hunk && a.side === b.side && a.line === b.line;
