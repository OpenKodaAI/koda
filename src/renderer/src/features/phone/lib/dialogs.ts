import { create } from 'zustand';

/** The menu closes with the tap, so the question of "Sign out" lives outside of it. */
export const usePhoneDialogs = create<{ signOut: boolean }>(() => ({ signOut: false }));
