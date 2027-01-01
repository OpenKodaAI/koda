import { useState } from 'react';
import { usePreferences, type ActivityDetail } from '@/shared/preferences';

/** How much of what an agent does the chat shows (Settings, and the menu of a conversation). */
export const useActivityDetail = (): ActivityDetail =>
  usePreferences((state) => state.activityDetail);

/**
 * Something that opens and closes. It starts as `byDefault` says, a press changes that, and when
 * the person chooses another level of detail the press no longer counts.
 */
export function useFold(byDefault: boolean): [open: boolean, toggle: () => void] {
  const [choice, setChoice] = useState<{ against: boolean; open: boolean }>();
  const open = choice?.against === byDefault ? choice.open : byDefault;
  return [open, () => setChoice({ against: byDefault, open: !open })];
}
