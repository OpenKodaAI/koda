import { createContext, use, type ReactNode } from 'react';

/** How markdown shows @mentions; provided by the chat (blocks stay free of chat state). */
export interface MentionsValue {
  /** Rewrites `@name` into mention links the renderer recognises. */
  link: (markdown: string) => string;
  /** Draws a mention for a link, or returns null when the link is not a mention. */
  render: (href: string | undefined, children: ReactNode) => ReactNode | null;
}

export const MentionsContext = createContext<MentionsValue | null>(null);

export function useMentions(): MentionsValue | null {
  return use(MentionsContext);
}
