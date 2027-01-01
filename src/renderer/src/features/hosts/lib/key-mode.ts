import type { HostDetailView } from '@/services';

/**
 * What the key of a host asks of the person (L24b §5.3). The Core compared it, so nothing here
 * guesses: `known` and `other` are about a key that was trusted on another computer, `match` is a
 * block whose reason is gone, and `unseen` a host that showed no key since Koda started.
 */
export type KeyMode = 'new' | 'known' | 'other' | 'changed' | 'revoked' | 'match' | 'unseen';

export function keyMode({
  shownKey,
  keyCheck,
}: Pick<HostDetailView, 'shownKey' | 'keyCheck'>): KeyMode {
  if (!shownKey || !keyCheck) return 'unseen';
  const { verdict, against } = keyCheck;
  if (verdict !== 'unknown') return verdict;
  if (!against) return 'new';
  return against.sha256 === shownKey.sha256 ? 'known' : 'other';
}

/** Another key was trusted, so both are shown and trust is not the first button. */
export const isWarning = (mode: KeyMode) => mode === 'changed' || mode === 'other';
