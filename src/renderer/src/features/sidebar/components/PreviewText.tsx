import { Fragment, useMemo } from 'react';
import { AgentMention } from '@/design-system/mascots';
import { splitMentions } from '@/features/chat';
import { useSidebarContext } from '../hooks/sidebar-context';

export interface PreviewTextProps {
  text: string;
}

/** A conversation's last-message preview, with each `@Agent` drawn as its mascot and name. */
export function PreviewText({ text }: PreviewTextProps) {
  const { agents } = useSidebarContext();
  const segments = useMemo(() => splitMentions(text, [...agents.values()]), [text, agents]);
  return (
    <>
      {segments.map((segment, index) =>
        segment.kind === 'mention' ? (
          // Inline rather than inline-flex, so a long preview still ends in an ellipsis inside
          // the name instead of clipping the mention.
          <AgentMention
            key={index}
            agent={segment.target}
            size={14}
            className="inline [&>:first-child]:mr-1 [&>:first-child]:align-[-0.2em]"
          />
        ) : (
          <Fragment key={index}>{segment.text}</Fragment>
        ),
      )}
    </>
  );
}
