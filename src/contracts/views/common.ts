export type ID = string;
/** ISO-8601 timestamp. */
export type ISODate = string;

export type Tone = 'neutral' | 'success' | 'warning' | 'danger' | 'info' | 'ai';

/** `profile.get` (L26 §2.3, §9 R18; entity `entities/profile.ts`). */
export interface User {
  id: ID;
  name: string;
  /** `null` when the profile has no email (`profile.update { email: null }`). */
  email: string | null;
  initials: string;
  /** Absent until an avatar is set (M4, L14). */
  avatarUrl?: string;
}
