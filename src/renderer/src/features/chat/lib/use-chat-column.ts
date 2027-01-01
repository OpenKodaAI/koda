import { usePreferences, type ChatWidth } from '@/shared/preferences';

/** Max width of the reading column (transcript, composer, skeleton) per the chat-width setting. */
export const chatColumnWidth: Record<ChatWidth, string> = {
  narrow: 'max-w-160',
  comfortable: 'max-w-190',
  wide: 'max-w-240',
};

/** The `max-w-*` class for the chat column, following Settings → Appearance → Chat width. */
export function useChatColumn(): string {
  const width = usePreferences((state) => state.chatWidth);
  return chatColumnWidth[width] ?? chatColumnWidth.comfortable;
}
