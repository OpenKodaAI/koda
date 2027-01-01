import { create } from 'zustand';
import type { OutputOf } from '@/services';

/** L29 §4.1. */
export type UpdateState = OutputOf<'updates.check'>['value'];

interface UpdatesStore {
  /** What the Core said last. Undefined: nothing yet, or the link is down. */
  update: UpdateState | undefined;
  /** The version that goes in as soon as no agent works. */
  waiting: string | undefined;
  /** The runs that an installation would stop, while a person is asked. 0: their number is unknown. */
  gate: number | undefined;
  set: (next: Partial<Omit<UpdatesStore, 'set'>>) => void;
}

/** Shared by the row in About, the toasts and the question about agents that work. */
export const useUpdates = create<UpdatesStore>((set) => ({
  update: undefined,
  waiting: undefined,
  gate: undefined,
  set,
}));
