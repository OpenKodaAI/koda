import type { ReactNode, Ref } from 'react';
import type { Agent } from '@/domain';
import type { PromptSegment } from '../lib/prompt-tokens';
import { PromptToken } from './PromptToken';

export interface PromptHighlightProps {
  segments: PromptSegment[];
  /** Agents by id, for the avatars of mentions. */
  agents: Map<string, Agent>;
  /** Where to put an empty marker (the `@` being completed), to place the menu under it. */
  markerAt: number | null;
  markerRef?: Ref<HTMLSpanElement>;
  className?: string;
  ref?: Ref<HTMLDivElement>;
}

/**
 * The text of the instructions field drawn again behind the (transparent) textarea, with tokens
 * highlighted. Hidden from assistive tech: the textarea stays the only accessible field.
 */
export function PromptHighlight({
  segments,
  agents,
  markerAt,
  markerRef,
  className,
  ref,
}: PromptHighlightProps) {
  const nodes: ReactNode[] = [];
  let offset = 0;
  const marker = <span key="marker" ref={markerRef} />;
  let placed = markerAt === null;
  segments.forEach((segment, index) => {
    const end = offset + segment.text.length;
    if (!placed && markerAt !== null && markerAt >= offset && markerAt < end) {
      placed = true;
      if (segment.kind === 'text') {
        const split = markerAt - offset;
        nodes.push(segment.text.slice(0, split), marker, segment.text.slice(split));
        offset = end;
        return;
      }
      nodes.push(marker);
    }
    nodes.push(
      segment.kind === 'text' ? (
        <span key={index}>{segment.text}</span>
      ) : (
        <PromptToken
          key={index}
          segment={segment}
          agent={segment.kind === 'agent' ? agents.get(segment.id) : undefined}
          variant="field"
        />
      ),
    );
    offset = end;
  });
  if (!placed) nodes.push(marker);
  return (
    <div ref={ref} aria-hidden className={className}>
      {nodes}
      {/* A trailing line break needs something after it to take up its line. */}
      {'​'}
    </div>
  );
}
